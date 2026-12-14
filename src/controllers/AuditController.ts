// ══════════════════════════════════════════════════════════════════════
// Audit & Error Diagnostics Controller (Thin HTTP Layer)
// ══════════════════════════════════════════════════════════════════════

import { Request, Response, NextFunction } from 'express';
import { AuditService } from '../services/audit.service';
import { extractPaginationParams, calculatePagination } from '../utils/pagination';
import logger from '../utils/logger';

const auditLogger = logger.child('AuditController');

export class AuditController {
  index = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const isSuper = req.user?.role === 'SUPER_ADMIN';
      const tenantId = req.tenantId;

      if (!tenantId && !isSuper) {
        res.redirect('/auth/login');
        return;
      }

      const params = extractPaginationParams(req, 20);
      const actionFilter = req.query.action as string | undefined;
      const effectiveTenantId = isSuper ? ((req.query.tenantId as string) || null) : (tenantId || null);

      const { logs, total, selectedAction } = await AuditService.getAuditLogs({
        tenantId: effectiveTenantId,
        action: actionFilter,
        search: params.search,
        startDate: params.startDate || undefined,
        endDate: params.endDate || undefined,
        limit: params.limit,
        offset: params.offset,
      });

      const pagination = calculatePagination(total, params, req);

      res.render('pages/audit/index', {
        title: 'Action & audit logs',
        logs,
        pagination,
        search: params.search,
        filters: params,
        selectedAction,
        currentPath: req.baseUrl || '/audit-logs',
      });
    } catch (error) {
      auditLogger.error('Failed to load audit logs', { error: String(error) });
      next(error);
    }
  };

  errorLogs = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const params = extractPaginationParams(req, 25);
      const levelFilter = req.query.level as string | undefined;

      const { errorLogs, total, selectedLevel } = await AuditService.getErrorLogs({
        level: levelFilter,
        limit: params.limit,
        offset: params.offset,
      });

      const pagination = calculatePagination(total, params, req);

      res.render('pages/admin/errorLogs', {
        title: 'System error diagnostics',
        errorLogs,
        pagination,
        selectedLevel,
        currentPath: req.originalUrl,
      });
    } catch (error) {
      auditLogger.error('Failed to load error logs', { error: String(error) });
      next(error);
    }
  };
}

export default new AuditController();
