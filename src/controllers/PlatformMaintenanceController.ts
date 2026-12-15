// ══════════════════════════════════════════════════════════════════════
// Super Admin: Platform maintenance windows
// (Thin HTTP layer over PlatformMaintenanceService)
// ══════════════════════════════════════════════════════════════════════

import { Request, Response, NextFunction } from 'express';
import { AuditAction } from '../models/types';
import { PlatformMaintenanceModel, maintenanceState, MaintenanceWindow } from '../models/platformMaintenance.model';
import { BroadcastModel, BROADCAST_AUDIENCES, AUDIENCE_ROLES } from '../models/broadcast.model';
import { SubscriptionModel } from '../models/subscription.model';
import {
  PlatformMaintenanceService,
  parseMaintenanceInput,
  previewBroadcastInput,
  formatDuration,
} from '../services/platformMaintenance.service';
import { formatUtc } from '../utils/zonedTime';
import { BroadcastService, renderBroadcastEmail } from '../services/broadcast.service';
import ActionLogService from '../services/actionLog.service';
import { PlatformHealthService } from '../services/platformHealth.service';
import { extractPaginationParams, calculatePagination } from '../utils/pagination';
import logger from '../utils/logger';

const ctlLogger = logger.child('PlatformMaintenanceController');
const BASE = '/admin/maintenance';

function wantsJson(req: Request): boolean {
  return String(req.headers.accept || '').includes('application/json') || req.is('application/json') === 'application/json';
}

async function formData() {
  const plans = await SubscriptionModel.findAllActivePlansRaw().catch(() => []);
  return { audiences: BROADCAST_AUDIENCES, roles: AUDIENCE_ROLES, plans };
}

/** Preview/test/count requests carry an unsaved form: fill in what the parser needs to accept it. */
function parseDraft(body: Record<string, any>) {
  const soon = new Date(Date.now() + 60 * 60_000);
  const later = new Date(Date.now() + 2 * 60 * 60_000);
  const local = (d: Date) => d.toISOString().slice(0, 16);
  return parseMaintenanceInput({
    ...body,
    title: body.title || '(untitled maintenance)',
    startsAt: body.startsAt || local(soon),
    endsAt: body.endsAt || local(later),
    tzOffset: body.startsAt ? body.tzOffset : '0',
    emailEnabled: '1',
  }, { forPreview: true });
}

let lastForcedHealthCheck = 0;

export class PlatformMaintenanceController {
  /** JSON health overview for the maintenance pages. ?refresh=1 re-runs live provider checks (at most every 15 s). */
  health = async (req: Request, res: Response): Promise<void> => {
    try {
      let force = req.query.refresh === '1';
      if (force && Date.now() - lastForcedHealthCheck < 15_000) force = false;
      if (force) lastForcedHealthCheck = Date.now();
      const report = await PlatformHealthService.getReport(force);
      res.set('Cache-Control', 'no-store');
      res.json({ success: true, report });
    } catch (error: any) {
      ctlLogger.error('Health overview failed', { error: error?.message });
      res.status(500).json({ success: false, message: 'Could not build the health overview.' });
    }
  };

  index = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const params = extractPaginationParams(req, 15);
      const [list, live] = await Promise.all([
        PlatformMaintenanceModel.list({ limit: params.limit, offset: params.offset }),
        PlatformMaintenanceService.getLive(),
      ]);
      const broadcastIds = list.rows.map((w) => w.emailBroadcastId).filter(Boolean) as string[];
      const broadcasts = new Map<string, any>();
      await Promise.all(
        broadcastIds.map(async (id) => {
          const b = await BroadcastModel.findById(id).catch(() => null);
          if (b) broadcasts.set(id, b);
        })
      );
      res.set('Cache-Control', 'no-store');
      res.render('pages/admin/maintenance/index', {
        title: 'Platform maintenance',
        windows: list.rows.map((w) => ({ ...w, state: maintenanceState(w), broadcast: w.emailBroadcastId ? broadcasts.get(w.emailBroadcastId) || null : null })),
        pagination: calculatePagination(list.total, params, req),
        live,
        formatUtc,
        formatDuration,
      });
    } catch (error) {
      ctlLogger.error('Failed to load maintenance windows', { error: String(error) });
      next(error);
    }
  };

  showNew = async (_req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      res.render('pages/admin/maintenance/edit', {
        title: 'Schedule maintenance',
        maintenance: {
          id: null,
          title: '',
          descriptionHtml: '<p>We are upgrading our servers to make the platform faster and more reliable.</p>',
          startsAt: null,
          endsAt: null,
          lockWrites: true,
          noticeHours: 24,
          emailEnabled: true,
          emailSubject: '',
          emailAudience: 'ALL_USERS',
          emailAudienceFilters: {},
          emailRespectUnsubscribes: false,
          emailSentAt: null,
          state: 'UPCOMING',
        },
        ...(await formData()),
      });
    } catch (error) {
      next(error);
    }
  };

  showEdit = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const w = await PlatformMaintenanceModel.findById(String(req.params.id));
      if (!w) {
        req.flash('error', 'Maintenance not found.');
        res.redirect(BASE);
        return;
      }
      const state = maintenanceState(w);
      if (state === 'COMPLETED' || state === 'CANCELLED') {
        req.flash('info', 'Finished or cancelled maintenance can no longer be edited.');
        res.redirect(BASE);
        return;
      }
      res.render('pages/admin/maintenance/edit', { title: `Edit maintenance: ${w.title}`, maintenance: { ...w, state }, ...(await formData()) });
    } catch (error) {
      next(error);
    }
  };

  save = async (req: Request, res: Response): Promise<void> => {
    const id = req.params.id ? String(req.params.id) : null;
    const back = id ? `${BASE}/${id}/edit` : `${BASE}/new`;
    try {
      const existing = id ? await PlatformMaintenanceModel.findById(id) : null;
      if (id && !existing) {
        req.flash('error', 'Maintenance not found.');
        res.redirect(BASE);
        return;
      }
      const parsed = parseMaintenanceInput(req.body || {}, { existing });
      if (!parsed.input) {
        req.flash('error', parsed.error || 'Invalid maintenance details.');
        res.redirect(back);
        return;
      }
      const input = parsed.input;
      const overlaps = await PlatformMaintenanceModel.findOverlapping(input.startsAt, input.endsAt, id);

      let message: string;
      let windowId = id;
      if (id) {
        const r = await PlatformMaintenanceService.update(id, input, { resendEmail: req.body?.resendEmail === '1' });
        if (!r.ok) {
          req.flash('error', r.message);
          res.redirect(BASE);
          return;
        }
        message = r.message;
      } else {
        const r = await PlatformMaintenanceService.create(input, req.user?.id || null);
        windowId = r.id;
        message = `Maintenance scheduled for ${formatUtc(input.startsAt)}.${r.emailMessage ? ` ${r.emailMessage}` : ''}`;
      }

      await ActionLogService.record(req, {
        action: id ? AuditAction.UPDATE : AuditAction.CREATE,
        entityType: 'PLATFORM_MAINTENANCE',
        entityId: windowId,
        description: `${id ? 'Updated' : 'Scheduled'} platform maintenance "${input.title}"`,
        metadata: {
          startsAt: input.startsAt.toISOString(),
          endsAt: input.endsAt.toISOString(),
          lockWrites: input.lockWrites,
          emailEnabled: input.emailEnabled,
          emailAudience: input.emailEnabled ? input.emailAudience : null,
        },
      });

      req.flash('success', message);
      if (overlaps.length) {
        req.flash('warning', `This overlaps ${overlaps.length} other scheduled maintenance window(s): ${overlaps.map((o) => `"${o.title}"`).join(', ')}.`);
      }
      res.redirect(BASE);
    } catch (error: any) {
      ctlLogger.error('Failed to save maintenance', { error: error?.message });
      req.flash('error', 'Could not save the maintenance.');
      res.redirect(back);
    }
  };

  action = async (req: Request, res: Response): Promise<void> => {
    const id = String(req.params.id);
    const action = String(req.params.action);
    let result: { ok: boolean; message: string };
    let w: MaintenanceWindow | null = null;
    try {
      w = await PlatformMaintenanceModel.findById(id);
      if (!w) {
        result = { ok: false, message: 'Maintenance not found.' };
      } else {
        switch (action) {
          case 'cancel':
            result = await PlatformMaintenanceService.cancel(id);
            break;
          case 'start':
            result = await PlatformMaintenanceService.startNow(id);
            break;
          case 'end':
            result = await PlatformMaintenanceService.endNow(id);
            break;
          case 'extend':
            result = await PlatformMaintenanceService.extend(id, Number(req.body?.minutes));
            break;
          case 'send-email':
            result = w.emailEnabled
              ? { ok: true, message: await PlatformMaintenanceService.sendEmailNotice(id, { updated: Boolean(w.emailSentAt) }) }
              : { ok: false, message: 'Email notices are turned off for this maintenance. Edit it to turn them on.' };
            break;
          case 'delete':
            result = await PlatformMaintenanceService.delete(id);
            break;
          default:
            result = { ok: false, message: 'Unknown action.' };
        }
      }
    } catch (error: any) {
      ctlLogger.error('Maintenance action failed', { id, action, error: error?.message });
      result = { ok: false, message: 'Something went wrong. Try again.' };
    }

    if (w) {
      await ActionLogService.record(req, {
        action: action === 'delete' ? AuditAction.DELETE : AuditAction.UPDATE,
        entityType: 'PLATFORM_MAINTENANCE',
        entityId: id,
        description: `Platform maintenance "${w.title}": ${action}`,
        metadata: { ok: result.ok, minutes: action === 'extend' ? Number(req.body?.minutes) : undefined },
      });
    }
    if (wantsJson(req)) {
      res.status(result.ok ? 200 : 400).json({ success: result.ok, message: result.message });
      return;
    }
    req.flash(result.ok ? 'success' : 'error', result.message);
    res.redirect(BASE);
  };

  /** Render the email notice for the unsaved form, exactly as it will be sent. */
  renderPreview = async (req: Request, res: Response): Promise<void> => {
    const parsed = parseDraft(req.body || {});
    if (!parsed.input) {
      res.status(400).json({ success: false, message: parsed.error });
      return;
    }
    const broadcast = previewBroadcastInput(parsed.input);
    res.set('Cache-Control', 'no-store');
    res.json({
      success: true,
      subject: broadcast.subject,
      html: renderBroadcastEmail({
        broadcast,
        recipient: { firstName: 'Jane', email: 'jane@example.com', organization: 'Acme Ltd' },
        forPreview: true,
      }),
    });
  };

  sendTest = async (req: Request, res: Response): Promise<void> => {
    const parsed = parseDraft(req.body || {});
    if (!parsed.input) {
      res.status(400).json({ success: false, message: parsed.error });
      return;
    }
    const to = String(req.body?.testEmail || req.user?.email || '');
    const result = await BroadcastService.sendTest({ broadcast: previewBroadcastInput(parsed.input), to, firstName: req.user?.firstName });
    res.status(result.ok ? 200 : 400).json({ success: result.ok, message: result.message });
  };

  audienceCount = async (req: Request, res: Response): Promise<void> => {
    try {
      const parsed = parseDraft(req.body || {});
      if (!parsed.input) {
        res.json({ success: true, total: 0, unsubscribed: 0 });
        return;
      }
      const i = parsed.input;
      const counts = await BroadcastModel.countAudience(i.emailAudience, i.emailAudienceFilters, i.emailRespectUnsubscribes, 'MAINTENANCE');
      res.json({ success: true, ...counts });
    } catch (error: any) {
      res.status(500).json({ success: false, message: error?.message || 'Could not count the audience.' });
    }
  };
}

export const platformMaintenanceController = new PlatformMaintenanceController();
export default platformMaintenanceController;
