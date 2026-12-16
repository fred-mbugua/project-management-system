// ══════════════════════════════════════════════════════════════════════
// Platform Admin: shared payment channels
// - Allow / revoke a tenant's use of the platform's card and M-Pesa accounts
// - Report of every payment the platform collected for a tenant, with export
//   and payout tracking
// ══════════════════════════════════════════════════════════════════════

import { Request, Response, NextFunction } from 'express';
import PlatformCollectionModel, {
  CollectedPayment,
  CollectionFilters,
  SHARED_CHANNELS,
  SharedChannel,
} from '../models/platformCollection.model';
import PlatformPaymentSettingsModel from '../models/platformSettings.model';
import { platformCardReady, platformStkReady } from '../services/tenantGateway.service';
import ActionLogService from '../services/actionLog.service';
import { AuditAction } from '../models/types';
import { buildCsv, buildXlsx, formatMoney, ReportColumn, REPORT_TZ } from '../utils/reportExport';
import logger from '../utils/logger';

const ctlLogger = logger.child('AdminPaymentSharingController');
const PAGE_SIZE = 100;

const CHANNEL_LABELS: Record<SharedChannel, string> = { CARD: 'Card (Paystack)', MPESA_STK: 'M-Pesa prompt' };

function parseDate(v: unknown): Date | undefined {
  const s = String(v || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return undefined;
  // Dates are picked in Nairobi time (the report's time zone).
  const d = new Date(`${s}T00:00:00+03:00`);
  return Number.isNaN(d.getTime()) ? undefined : d;
}

function readFilters(q: Record<string, any>): { filters: CollectionFilters; raw: Record<string, string> } {
  const raw = {
    tenantId: String(q.tenantId || '').slice(0, 64),
    channel: String(q.channel || ''),
    status: String(q.status || ''),
    payoutStatus: String(q.payoutStatus || ''),
    from: String(q.from || ''),
    to: String(q.to || ''),
    q: String(q.q || '').trim().slice(0, 100),
  };
  const to = parseDate(raw.to);
  return {
    raw,
    filters: {
      tenantId: raw.tenantId || undefined,
      channel: (SHARED_CHANNELS as string[]).includes(raw.channel) ? (raw.channel as SharedChannel) : undefined,
      status: ['PENDING', 'SUCCESS', 'FAILED'].includes(raw.status) ? (raw.status as any) : undefined,
      payoutStatus: ['UNPAID', 'PAID_OUT'].includes(raw.payoutStatus) ? (raw.payoutStatus as any) : undefined,
      from: parseDate(raw.from),
      // inclusive end date
      to: to ? new Date(to.getTime() + 24 * 3600 * 1000) : undefined,
      search: raw.q || undefined,
    },
  };
}

const EXPORT_COLUMNS: ReportColumn<CollectedPayment>[] = [
  { header: 'Reference', type: 'text', value: (r) => r.reference, xlsxWidth: 26 },
  { header: 'Tenant', type: 'text', value: (r) => r.tenant_name, xlsxWidth: 28 },
  { header: 'Tenant ID', type: 'text', value: (r) => r.tenant_id, xlsxWidth: 38 },
  { header: 'Channel', type: 'text', value: (r) => CHANNEL_LABELS[r.channel] || r.channel },
  { header: 'Invoice', type: 'text', value: (r) => r.invoice_number },
  { header: 'Amount', type: 'money', value: (r) => Number(r.amount) },
  { header: 'Currency', type: 'text', value: (r) => r.currency },
  { header: 'Status', type: 'text', value: (r) => r.status },
  { header: 'Paid at', type: 'datetime', value: (r) => (r.paid_at ? new Date(r.paid_at) : null) },
  { header: 'Created at', type: 'datetime', value: (r) => new Date(r.created_at) },
  { header: 'Gateway reference', type: 'text', value: (r) => r.gateway_reference, xlsxWidth: 30 },
  { header: 'Gateway receipt', type: 'text', value: (r) => r.gateway_receipt },
  { header: 'Payer email', type: 'text', value: (r) => r.payer_email },
  { header: 'Payer phone', type: 'text', value: (r) => r.payer_phone },
  { header: 'Payout status', type: 'text', value: (r) => (r.payout_status === 'PAID_OUT' ? 'Paid out' : 'Not paid out') },
  { header: 'Payout reference', type: 'text', value: (r) => r.payout_reference },
  { header: 'Paid out at', type: 'datetime', value: (r) => (r.payout_at ? new Date(r.payout_at) : null) },
  { header: 'Failure reason', type: 'text', value: (r) => r.failure_reason, xlsxWidth: 30 },
];

export class AdminPaymentSharingController {
  index = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const search = String(req.query.q || '').trim().slice(0, 100);
      const [tenants, settings] = await Promise.all([
        PlatformCollectionModel.listTenantsForSharing(search || undefined),
        PlatformPaymentSettingsModel.getSettings(),
      ]);
      res.render('pages/admin/payment-sharing', {
        title: 'Shared payment channels',
        tenants,
        search,
        platformCardReady: platformCardReady(settings),
        platformStkReady: platformStkReady(settings),
        formatMoney,
      });
    } catch (error) {
      ctlLogger.error('Failed to load shared payment channels', { error: String(error) });
      next(error);
    }
  };

  setGrant = async (req: Request, res: Response): Promise<void> => {
    const tenantId = String(req.params.tenantId || '');
    const channel = String(req.body?.channel || '') as SharedChannel;
    const allowed = String(req.body?.allowed || '') === '1';
    const back = `/admin/payment-sharing${req.body?.q ? `?q=${encodeURIComponent(String(req.body.q))}` : ''}`;
    if (!tenantId || !SHARED_CHANNELS.includes(channel)) {
      req.flash('error', 'Unknown tenant or channel.');
      res.redirect(back);
      return;
    }
    try {
      await PlatformCollectionModel.setGrant(tenantId, channel, allowed, req.user?.id || null);
      await ActionLogService.record(req, {
        action: AuditAction.SETTINGS_CHANGE,
        entityType: 'TENANT',
        entityId: tenantId,
        description: `${allowed ? 'Allowed' : 'Revoked'} use of the platform ${CHANNEL_LABELS[channel]} account`,
        metadata: { channel, allowed },
      });
      req.flash('success', `${CHANNEL_LABELS[channel]}: platform account ${allowed ? 'allowed' : 'revoked'}.`);
    } catch (error) {
      ctlLogger.error('Failed to change platform gateway grant', { error: String(error), tenantId, channel });
      req.flash('error', 'Could not save the change.');
    }
    res.redirect(back);
  };

  collections = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { filters, raw } = readFilters(req.query as any);
      const format = String(req.query.export || '');

      if (format === 'csv' || format === 'xlsx') {
        const rows = await PlatformCollectionModel.list(filters, 50000, 0);
        const totals = await PlatformCollectionModel.totals(filters);
        await ActionLogService.record(req, {
          action: AuditAction.EXPORT,
          entityType: 'PLATFORM_COLLECTIONS',
          description: `Exported ${rows.length} platform-collected payment(s) as ${format.toUpperCase()}`,
          metadata: { filters: raw },
        });
        const stamp = new Date().toISOString().slice(0, 10);
        if (format === 'csv') {
          res.set('Content-Type', 'text/csv; charset=utf-8');
          res.set('Content-Disposition', `attachment; filename="platform-collections-${stamp}.csv"`);
          res.send(buildCsv(EXPORT_COLUMNS, rows));
          return;
        }
        const filterPairs: Array<[string, string]> = Object.entries(raw)
          .filter(([, v]) => v)
          .map(([k, v]) => [k, v]);
        const buf = buildXlsx(
          EXPORT_COLUMNS,
          rows,
          {
            title: 'Payments collected for tenants',
            subtitle: `Times in ${REPORT_TZ}`,
            filters: filterPairs,
            totals: totals.flatMap((t) => [
              [`Collected (${t.currency})`, formatMoney(t.collected)] as [string, string],
              [`Not paid out (${t.currency})`, formatMoney(t.unpaid_out)] as [string, string],
            ]),
          },
          'Collections'
        );
        res.set('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.set('Content-Disposition', `attachment; filename="platform-collections-${stamp}.xlsx"`);
        res.send(buf);
        return;
      }

      const page = Math.max(1, parseInt(String(req.query.page || '1'), 10) || 1);
      const [rows, total, totals, tenantOptions] = await Promise.all([
        PlatformCollectionModel.list(filters, PAGE_SIZE, (page - 1) * PAGE_SIZE),
        PlatformCollectionModel.count(filters),
        PlatformCollectionModel.totals(filters),
        PlatformCollectionModel.listTenantOptions(),
      ]);
      const exportQs = new URLSearchParams(Object.entries(raw).filter(([, v]) => v)).toString();
      res.render('pages/admin/payment-collections', {
        title: 'Payments collected for tenants',
        rows,
        total,
        totals,
        page,
        pageCount: Math.max(1, Math.ceil(total / PAGE_SIZE)),
        filters: raw,
        exportQs,
        tenantOptions,
        channelLabels: CHANNEL_LABELS,
        formatMoney,
      });
    } catch (error) {
      ctlLogger.error('Failed to load platform collections', { error: String(error) });
      next(error);
    }
  };

  markPaidOut = async (req: Request, res: Response): Promise<void> => {
    const idsRaw = req.body?.ids;
    const ids = (Array.isArray(idsRaw) ? idsRaw : idsRaw ? [idsRaw] : [])
      .map((v: unknown) => String(v))
      .filter((v: string) => /^[A-Za-z0-9-]{1,64}$/.test(v))
      .slice(0, 1000);
    const payoutReference = String(req.body?.payoutReference || '').trim();
    const back = `/admin/payment-sharing/collections${req.body?.returnQs ? `?${String(req.body.returnQs).replace(/[^A-Za-z0-9=&%._-]/g, '')}` : ''}`;
    if (!ids.length || !payoutReference) {
      req.flash('error', 'Select at least one payment and enter the payout reference (e.g. the bank or M-Pesa transfer code).');
      res.redirect(back);
      return;
    }
    try {
      const updated = await PlatformCollectionModel.markPaidOut(ids, payoutReference, req.user?.id || null);
      await ActionLogService.record(req, {
        action: AuditAction.PAYMENT,
        entityType: 'PLATFORM_COLLECTIONS',
        description: `Marked ${updated} platform-collected payment(s) as paid out (${payoutReference})`,
        metadata: { ids, payoutReference },
      });
      req.flash('success', `${updated} payment(s) marked as paid out.`);
    } catch (error) {
      ctlLogger.error('Failed to mark collections paid out', { error: String(error) });
      req.flash('error', 'Could not mark the payments as paid out.');
    }
    res.redirect(back);
  };
}

export const adminPaymentSharingController = new AdminPaymentSharingController();
export default adminPaymentSharingController;
