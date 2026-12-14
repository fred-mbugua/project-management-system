// ══════════════════════════════════════════════════════════════════════
// Audit & Error Diagnostics Service
// ══════════════════════════════════════════════════════════════════════

import { AuditLogModel } from '../models/auditLog.model';
import { ErrorLogModel } from '../models/errorLog.model';

export class AuditService {
  static async getAuditLogs(params: {
    tenantId: string | null;
    action?: string;
    search?: string;
    startDate?: string;
    endDate?: string;
    limit: number;
    offset: number;
  }) {
    const cleanAction = params.action && params.action.trim() !== '' ? params.action : undefined;
    const [logs, total] = await Promise.all([
      AuditLogModel.findWithUser({
        tenantId: params.tenantId,
        action: cleanAction,
        search: params.search,
        startDate: params.startDate || undefined,
        endDate: params.endDate || undefined,
        limit: params.limit,
        offset: params.offset,
      }),
      AuditLogModel.count({
        tenantId: params.tenantId,
        action: cleanAction,
        search: params.search,
        startDate: params.startDate || undefined,
        endDate: params.endDate || undefined,
      }),
    ]);

    return { logs, total, selectedAction: params.action || '' };
  }

  static async getErrorLogs(params: { level?: string; limit: number; offset: number }) {
    const cleanLevel = params.level && params.level.trim() !== '' ? params.level : undefined;
    const [errorLogs, total] = await Promise.all([
      ErrorLogModel.findRecent({
        level: cleanLevel,
        limit: params.limit,
        offset: params.offset,
      }),
      ErrorLogModel.count({ level: cleanLevel }),
    ]);

    return { errorLogs, total, selectedLevel: params.level || '' };
  }
}

export default AuditService;
