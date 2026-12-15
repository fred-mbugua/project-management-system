// ══════════════════════════════════════════════════════════════════════
// Super Admin: Platform SMS providers & pricing, and Email Broadcasts
// (Thin HTTP layer over SmsService / BroadcastService)
// ══════════════════════════════════════════════════════════════════════

import { Request, Response, NextFunction } from 'express';
import { AuditAction } from '../models/types';
import { SmsModel } from '../models/sms.model';
import { getCurrentUsageMonth } from '../models/notification.model';
import {
  BroadcastModel,
  BROADCAST_AUDIENCES,
  BROADCAST_CATEGORIES,
  AUDIENCE_ROLES,
  ALWAYS_RESPECT_UNSUBSCRIBE,
  AudienceFilters,
  BroadcastAudience,
} from '../models/broadcast.model';
import { SubscriptionModel } from '../models/subscription.model';
import { SmsService, savedSecretKeys } from '../services/sms.service';
import { SMS_PROVIDERS, SMS_PROVIDER_KEYS } from '../services/sms/providers';
import { maskPhone } from '../services/sms/smsText';
import { BroadcastService, parseBroadcastInput, renderBroadcastEmail } from '../services/broadcast.service';
import ActionLogService from '../services/actionLog.service';
import { extractPaginationParams, calculatePagination } from '../utils/pagination';
import { buildCsv, ReportColumn } from '../utils/reportExport';
import logger from '../utils/logger';

const ctlLogger = logger.child('AdminMessagingController');

function wantsJson(req: Request): boolean {
  return String(req.headers.accept || '').includes('application/json') || req.is('application/json') === 'application/json';
}

export class AdminMessagingController {
  // ── SMS ────────────────────────────────────────────────────────────

  smsIndex = async (_req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const usageMonth = getCurrentUsageMonth();
      const [settings, providerRows, overview, failures] = await Promise.all([
        SmsModel.getPlatformSettings(),
        SmsModel.listPlatformProviders(),
        SmsModel.getAdminOverview(usageMonth),
        SmsModel.listRecentFailures(20),
      ]);
      const rowsByKey = new Map(providerRows.map((r) => [r.provider, r]));
      const providers = SMS_PROVIDER_KEYS.map((key) => {
        const row = rowsByKey.get(key);
        return {
          def: SMS_PROVIDERS[key],
          isEnabled: Boolean(row?.isEnabled),
          config: row?.config || {},
          savedSecrets: savedSecretKeys(row?.secretsEnc || null),
          lastTestAt: row?.lastTestAt || null,
          lastTestOk: row?.lastTestOk ?? null,
          lastTestMessage: row?.lastTestMessage || null,
        };
      });
      const available = await SmsService.isPlatformSmsAvailable(settings);

      res.set('Cache-Control', 'no-store');
      res.render('pages/admin/sms', {
        title: 'Platform SMS',
        settings,
        providers,
        overview,
        failures: failures.map((f: any) => ({ ...f, recipient: maskPhone(f.recipient) })),
        usageMonth,
        platformAvailable: available,
      });
    } catch (error) {
      ctlLogger.error('Failed to load platform SMS page', { error: String(error) });
      next(error);
    }
  };

  smsUpdate = async (req: Request, res: Response): Promise<void> => {
    try {
      const result = await SmsService.savePlatformSettings(req.user?.id || null, req.body || {});
      if (result.ok) {
        await ActionLogService.record(req, {
          action: AuditAction.UPDATE,
          entityType: 'PLATFORM_SMS_SETTINGS',
          entityId: 'platform',
          description: 'Updated platform SMS providers and pricing',
          metadata: {
            platformSmsEnabled: req.body?.platformSmsEnabled === '1',
            pricePerSms: req.body?.pricePerSms,
            defaultProvider: req.body?.defaultProvider,
          },
        });
      }
      req.flash(result.ok ? 'success' : 'error', result.message);
    } catch (error: any) {
      ctlLogger.error('Failed to save platform SMS settings', { error: error?.message });
      req.flash('error', 'Could not save platform SMS settings.');
    }
    res.redirect('/admin/sms');
  };

  smsTest = async (req: Request, res: Response): Promise<void> => {
    try {
      const result = await SmsService.testPlatformProvider({
        provider: String(req.body?.provider || ''),
        testPhone: typeof req.body?.testPhone === 'string' ? req.body.testPhone : '',
        body: req.body || {},
      });
      res.set('Cache-Control', 'no-store');
      res.status(result.success ? 200 : 400).json(result);
    } catch (error: any) {
      res.status(500).json({ success: false, message: error?.message || 'SMS test failed.' });
    }
  };

  // ── Broadcasts ─────────────────────────────────────────────────────

  broadcastsIndex = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const params = extractPaginationParams(req, 15);
      const status = typeof req.query.status === 'string' ? req.query.status : '';
      const [list, stats, unsubscribes] = await Promise.all([
        BroadcastModel.list({ status: status || undefined, search: params.search, limit: params.limit, offset: params.offset }),
        BroadcastModel.getDashboardStats(),
        BroadcastModel.listUnsubscribes(20),
      ]);
      res.set('Cache-Control', 'no-store');
      res.render('pages/admin/broadcasts/index', {
        title: 'Email broadcasts',
        broadcasts: list.rows,
        pagination: calculatePagination(list.total, params, req),
        stats,
        unsubscribes,
        filters: { status, q: params.search },
        categories: BROADCAST_CATEGORIES,
      });
    } catch (error) {
      ctlLogger.error('Failed to load broadcasts', { error: String(error) });
      next(error);
    }
  };

  private async formData() {
    const plans = await SubscriptionModel.findAllActivePlansRaw().catch(() => []);
    return {
      categories: BROADCAST_CATEGORIES,
      audiences: BROADCAST_AUDIENCES,
      roles: AUDIENCE_ROLES,
      plans,
      alwaysRespect: ALWAYS_RESPECT_UNSUBSCRIBE,
    };
  }

  broadcastNew = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      let template: any = null;
      if (typeof req.query.from === 'string') template = await BroadcastModel.findById(req.query.from);
      res.render('pages/admin/broadcasts/edit', {
        title: 'New email broadcast',
        broadcast: template
          ? { ...template, id: null, status: 'DRAFT', name: `${template.name} (copy)` }
          : {
              id: null,
              name: '',
              subject: '',
              preheader: '',
              category: 'ANNOUNCEMENT',
              htmlBody: '<p>Hi {{first_name}},</p><p></p>',
              audience: 'TENANT_OWNERS',
              audienceFilters: {},
              respectUnsubscribes: true,
              fromName: '',
              replyTo: '',
              status: 'DRAFT',
            },
        ...(await this.formData()),
      });
    } catch (error) {
      next(error);
    }
  };

  broadcastEdit = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const b = await BroadcastModel.findById(String(req.params.id));
      if (!b) {
        req.flash('error', 'Broadcast not found.');
        res.redirect('/admin/broadcasts');
        return;
      }
      if (!['DRAFT', 'SCHEDULED'].includes(b.status)) {
        res.redirect(`/admin/broadcasts/${b.id}`);
        return;
      }
      res.render('pages/admin/broadcasts/edit', { title: `Edit: ${b.name}`, broadcast: b, ...(await this.formData()) });
    } catch (error) {
      next(error);
    }
  };

  /** Create or update, then optionally send now / schedule, based on the submit button pressed. */
  broadcastSave = async (req: Request, res: Response): Promise<void> => {
    const id = req.params.id ? String(req.params.id) : null;
    const parsed = parseBroadcastInput(req.body || {});
    if (!parsed.input) {
      req.flash('error', parsed.error || 'Invalid broadcast.');
      res.redirect(id ? `/admin/broadcasts/${id}/edit` : '/admin/broadcasts/new');
      return;
    }
    try {
      let broadcastId = id;
      if (broadcastId) {
        const r = await BroadcastService.update(broadcastId, parsed.input);
        if (!r.ok) {
          req.flash('error', r.message);
          res.redirect(`/admin/broadcasts/${broadcastId}`);
          return;
        }
      } else {
        broadcastId = await BroadcastService.create(parsed.input, req.user?.id || null);
      }

      const action = String(req.body?.intent || 'save');
      let message = 'Draft saved.';
      let ok = true;
      if (action === 'send') {
        const r = await BroadcastService.sendNow(broadcastId);
        ok = r.ok;
        message = r.message;
      } else if (action === 'schedule') {
        // datetime-local value is interpreted in the admin's offset sent from the browser.
        const raw = String(req.body?.scheduledAt || '');
        const offsetMin = parseInt(String(req.body?.tzOffset || '0'), 10) || 0;
        const when = raw ? new Date(new Date(`${raw}:00Z`).getTime() + offsetMin * 60_000) : new Date(NaN);
        const r = await BroadcastService.schedule(broadcastId, when);
        ok = r.ok;
        message = r.message;
      }
      if (action === 'send' || action === 'schedule') {
        await ActionLogService.record(req, {
          action: AuditAction.UPDATE,
          entityType: 'EMAIL_BROADCAST',
          entityId: broadcastId,
          description: `${action === 'send' ? 'Sent' : 'Scheduled'} email broadcast "${parsed.input.subject}"`,
          metadata: { audience: parsed.input.audience, category: parsed.input.category, ok },
        });
      }
      req.flash(ok ? 'success' : 'error', message);
      res.redirect(ok && action !== 'save' ? `/admin/broadcasts/${broadcastId}` : `/admin/broadcasts/${broadcastId}/edit`);
    } catch (error: any) {
      ctlLogger.error('Failed to save broadcast', { error: error?.message });
      req.flash('error', 'Could not save the broadcast.');
      res.redirect(id ? `/admin/broadcasts/${id}/edit` : '/admin/broadcasts/new');
    }
  };

  broadcastShow = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const b = await BroadcastModel.findById(String(req.params.id));
      if (!b) {
        req.flash('error', 'Broadcast not found.');
        res.redirect('/admin/broadcasts');
        return;
      }
      const report = await BroadcastModel.getReport(b.id);
      res.set('Cache-Control', 'no-store');
      if (req.query.format === 'json') {
        res.json({ broadcast: { status: b.status, sentCount: b.sentCount, failedCount: b.failedCount, totalRecipients: b.totalRecipients }, stats: report.stats });
        return;
      }
      res.render('pages/admin/broadcasts/show', {
        title: `Broadcast: ${b.name}`,
        broadcast: b,
        report,
        categories: BROADCAST_CATEGORIES,
        audiences: BROADCAST_AUDIENCES,
      });
    } catch (error) {
      next(error);
    }
  };

  broadcastPreview = async (req: Request, res: Response): Promise<void> => {
    const b = await BroadcastModel.findById(String(req.params.id));
    if (!b) {
      res.status(404).send('Not found');
      return;
    }
    res.set('Cache-Control', 'no-store');
    res.type('html').send(
      renderBroadcastEmail({ broadcast: b, recipient: { firstName: 'Jane', email: 'jane@example.com', organization: 'Acme Ltd' }, forPreview: true })
    );
  };

  /** Live preview of unsaved editor content (rendered server-side so it matches what is sent). */
  broadcastRenderPreview = async (req: Request, res: Response): Promise<void> => {
    const parsed = parseBroadcastInput({ ...(req.body || {}), subject: req.body?.subject || '(no subject)' });
    if (!parsed.input) {
      res.status(400).json({ success: false, message: parsed.error });
      return;
    }
    res.set('Cache-Control', 'no-store');
    res.json({
      success: true,
      html: renderBroadcastEmail({
        broadcast: parsed.input,
        recipient: { firstName: 'Jane', email: 'jane@example.com', organization: 'Acme Ltd' },
        forPreview: true,
      }),
    });
  };

  broadcastAudienceCount = async (req: Request, res: Response): Promise<void> => {
    try {
      const parsed = parseBroadcastInput({ ...(req.body || {}), subject: 'count' });
      const input = parsed.input!;
      const counts = await BroadcastModel.countAudience(input.audience as BroadcastAudience, input.audienceFilters as AudienceFilters, input.respectUnsubscribes, input.category);
      res.json({ success: true, ...counts });
    } catch (error: any) {
      res.status(500).json({ success: false, message: error?.message || 'Could not count the audience.' });
    }
  };

  broadcastTest = async (req: Request, res: Response): Promise<void> => {
    const parsed = parseBroadcastInput(req.body || {});
    if (!parsed.input) {
      res.status(400).json({ success: false, message: parsed.error });
      return;
    }
    const to = String(req.body?.testEmail || req.user?.email || '');
    const result = await BroadcastService.sendTest({ broadcast: parsed.input, to, firstName: req.user?.firstName });
    res.status(result.ok ? 200 : 400).json({ success: result.ok, message: result.message });
  };

  broadcastAction = async (req: Request, res: Response): Promise<void> => {
    const id = String(req.params.id);
    const action = String(req.params.action);
    let result: { ok: boolean; message: string };
    switch (action) {
      case 'send':
        result = await BroadcastService.sendNow(id);
        break;
      case 'pause':
        result = await BroadcastService.pause(id);
        break;
      case 'resume':
        result = await BroadcastService.resume(id);
        break;
      case 'cancel':
        result = await BroadcastService.cancel(id);
        break;
      case 'unschedule':
        result = await BroadcastService.unschedule(id);
        break;
      case 'duplicate': {
        const newId = await BroadcastService.duplicate(id, req.user?.id || null);
        if (newId) {
          req.flash('success', 'Copied to a new draft.');
          res.redirect(`/admin/broadcasts/${newId}/edit`);
          return;
        }
        result = { ok: false, message: 'Broadcast not found.' };
        break;
      }
      case 'delete': {
        const deleted = await BroadcastModel.delete(id);
        req.flash(deleted ? 'success' : 'error', deleted ? 'Broadcast deleted.' : 'Only drafts and cancelled broadcasts can be deleted.');
        res.redirect('/admin/broadcasts');
        return;
      }
      default:
        result = { ok: false, message: 'Unknown action.' };
    }
    await ActionLogService.record(req, {
      action: AuditAction.UPDATE,
      entityType: 'EMAIL_BROADCAST',
      entityId: id,
      description: `Broadcast action: ${action}`,
      metadata: { ok: result.ok },
    });
    if (wantsJson(req)) {
      res.status(result.ok ? 200 : 400).json({ success: result.ok, message: result.message });
      return;
    }
    req.flash(result.ok ? 'success' : 'error', result.message);
    res.redirect(`/admin/broadcasts/${id}`);
  };

  broadcastExport = async (req: Request, res: Response): Promise<void> => {
    const b = await BroadcastModel.findById(String(req.params.id));
    if (!b) {
      res.status(404).send('Not found');
      return;
    }
    const rows = await BroadcastModel.exportRecipients(b.id);
    const columns: ReportColumn<any>[] = [
      { header: 'Email', type: 'text', value: (r) => r.email },
      { header: 'First name', type: 'text', value: (r) => r.first_name },
      { header: 'Organization', type: 'text', value: (r) => r.organization },
      { header: 'Status', type: 'text', value: (r) => r.status },
      { header: 'Sent at', type: 'datetime', value: (r) => (r.sent_at ? new Date(r.sent_at) : null) },
      { header: 'First opened', type: 'datetime', value: (r) => (r.opened_at ? new Date(r.opened_at) : null) },
      { header: 'Opens', type: 'int', value: (r) => r.open_count },
      { header: 'First click', type: 'datetime', value: (r) => (r.clicked_at ? new Date(r.clicked_at) : null) },
      { header: 'Clicks', type: 'int', value: (r) => r.click_count },
      { header: 'Unsubscribed at', type: 'datetime', value: (r) => (r.unsubscribed_at ? new Date(r.unsubscribed_at) : null) },
      { header: 'Error', type: 'text', value: (r) => r.error },
    ];
    const safeName = b.name.replace(/[^a-z0-9-_]+/gi, '-').slice(0, 60) || 'broadcast';
    res.set('Content-Type', 'text/csv; charset=utf-8');
    res.set('Content-Disposition', `attachment; filename="${safeName}-recipients.csv"`);
    res.send(buildCsv(columns, rows));
  };
}

export const adminMessagingController = new AdminMessagingController();
export default adminMessagingController;
