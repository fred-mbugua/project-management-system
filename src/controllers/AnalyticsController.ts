// ══════════════════════════════════════════════════════════════════════
// Platform Analytics Controller (Super Admin)
// GET /admin/analytics          - traffic, tenant usage & billing dashboard
// GET /admin/analytics/export   - CSV / Excel / PDF exports of the same data
// ══════════════════════════════════════════════════════════════════════

import { Request, Response, NextFunction } from 'express';
import * as AnalyticsService from '../services/analytics.service';
import type { ExportDataset, ExportFormat } from '../services/analytics.service';
import { formatMoney } from '../utils/reportExport';
import { ActionLogService } from '../services/actionLog.service';
import { AuditAction } from '../models/types';
import logger from '../utils/logger';

const analyticsLogger = logger.child('AnalyticsController');

/** Builds query strings that keep the current filters while overriding some */
function makeQueryBuilder(req: Request) {
  const keep = ['preset', 'startDate', 'endDate', 'granularity', 'tenant', 'q', 'sort', 'ledger', 'status', 'stream', 'page', 'country', 'region', 'geoq'];
  return (overrides: Record<string, string | number | null | undefined> = {}): string => {
    const params = new URLSearchParams();
    for (const key of keep) {
      const v = req.query[key];
      if (typeof v === 'string' && v.trim()) params.set(key, v.trim());
    }
    for (const [k, v] of Object.entries(overrides)) {
      if (v === null || v === undefined || v === '') params.delete(k);
      else params.set(k, String(v));
    }
    const s = params.toString();
    return s ? `?${s}` : '';
  };
}

export class AnalyticsController {
  index = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const tenantOptions = await AnalyticsService.getTenantOptions();
      const filters = AnalyticsService.parseFilters(req, new Set(tenantOptions.map((t) => t.id)));
      const data = await AnalyticsService.buildDashboard(filters);
      const selectedTenant = tenantOptions.find((t) => t.id === filters.tenantId) || null;

      res.render('pages/admin/analytics', {
        title: 'Analytics',
        filters,
        data,
        tenantOptions,
        selectedTenant,
        buildQuery: makeQueryBuilder(req),
        formatMoney,
        formatVolume: AnalyticsService.formatVolume,
        streamLabel: AnalyticsService.streamLabel,
        methodLabel: AnalyticsService.methodLabel,
        countryName: AnalyticsService.countryName,
        chartData: {
          granularity: filters.granularity,
          web: data.webSeries,
          app: data.appSeries,
          revenue: data.revenueSeries
        },
      });
    } catch (error) {
      analyticsLogger.error('Failed to load analytics', { error: String(error) });
      next(error);
    }
  };

  export = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const datasetRaw = String(req.query.dataset || 'revenue');
      const formatRaw = String(req.query.format || 'csv');
      const dataset: ExportDataset = (['revenue', 'client-payments', 'tenant-usage', 'geography'].includes(datasetRaw) ? datasetRaw : 'revenue') as ExportDataset;
      const format: ExportFormat = (['csv', 'xlsx', 'pdf'].includes(formatRaw) ? formatRaw : 'csv') as ExportFormat;

      const tenantOptions = await AnalyticsService.getTenantOptions();
      const filters = AnalyticsService.parseFilters(req, new Set(tenantOptions.map((t) => t.id)));
      const tenantName = tenantOptions.find((t) => t.id === filters.tenantId)?.name || null;

      const result = await AnalyticsService.buildExport(filters, dataset, format, tenantName);

      // Financial exports leave a trail in the audit log (non-blocking on failure)
      await ActionLogService.record(req, {
        action: AuditAction.EXPORT,
        entityType: 'ANALYTICS',
        entityId: dataset,
        description: `Exported ${result.rowCount} ${dataset} records as ${format.toUpperCase()} (${filters.startDate} to ${filters.endDate})`,
        metadata: {
          dataset,
          format,
          tenantId: filters.tenantId,
          search: filters.search || null,
          status: filters.status,
          country: filters.country,
          region: filters.region,
        },
      });

      res.setHeader('Content-Type', result.contentType);
      res.setHeader('Content-Disposition', `attachment; filename="${result.filename}"`);
      res.setHeader('Cache-Control', 'no-store');
      res.send(result.buffer);
    } catch (error) {
      analyticsLogger.error('Failed to export analytics', { error: String(error) });
      next(error);
    }
  };
}

export default new AnalyticsController();
