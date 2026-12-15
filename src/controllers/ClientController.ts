// ══════════════════════════════════════════════════════════════════════
// Client Controller (Thin HTTP Layer)
// ══════════════════════════════════════════════════════════════════════

import { Request, Response, NextFunction } from 'express';
import { AuditAction } from '../models/types';
import { ClientService } from '../services/client.service';
import { AssetService } from '../services/asset.service';
import ActionLogService from '../services/actionLog.service';
import { extractPaginationParams, calculatePagination } from '../utils/pagination';
import logger from '../utils/logger';

const clientLogger = logger.child('ClientController');

export class ClientController {
  index = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const isSuper = req.user?.role === 'SUPER_ADMIN';
      const tenantId = req.tenantId;
      if (!tenantId && !isSuper) {
        res.redirect('/auth/login');
        return;
      }

      const params = extractPaginationParams(req, 10);
      const { rows, total } = await ClientService.listClients({
        isSuper,
        tenantId,
        search: params.search,
        startDate: params.startDate || undefined,
        endDate: params.endDate || undefined,
        limit: params.limit,
        offset: params.offset,
      });

      const pagination = calculatePagination(total, params, req);

      res.render('pages/clients/index', {
        title: 'Clients',
        clients: rows,
        pagination,
        filters: params,
      });
    } catch (error) {
      clientLogger.error('Failed to list clients', { error: String(error) });
      next(error);
    }
  };

  showNew = async (_req: Request, res: Response): Promise<void> => {
    res.render('pages/clients/new', {
      title: 'New client',
    });
  };

  create = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const tenantId = req.tenantId;
      if (!tenantId) {
        res.redirect('/auth/login');
        return;
      }

      const result = await ClientService.createClient(tenantId, req.body);
      if (!result.success || !result.client) {
        req.flash('error', result.error || 'Failed to create client.');
        res.redirect('/clients/new');
        return;
      }

      await ActionLogService.record(req, {
        action: AuditAction.CREATE,
        entityType: 'client',
        entityId: result.client.id,
        description: `Created new client profile "${result.client.name}"`,
      });

      req.flash('success', `Client "${result.client.name}" added successfully.`);
      res.redirect('/clients');
    } catch (error) {
      clientLogger.error('Failed to create client', { error: String(error) });
      next(error);
    }
  };

  showEdit = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const id = String(req.params.id);
      const tenantId = req.tenantId;
      const isSuper = req.user?.role === 'SUPER_ADMIN';

      if (!tenantId && !isSuper) {
        res.redirect('/auth/login');
        return;
      }

      const client = await ClientService.getClient(id, tenantId || null, isSuper);
      if (!client) {
        req.flash('error', 'Client not found.');
        res.redirect('/clients');
        return;
      }

      const clientTenantId = (client as any).tenantId || tenantId;
      const assetData = clientTenantId
        ? await AssetService.forClient(client.id, clientTenantId).catch(() => null)
        : null;

      res.render('pages/clients/edit', {
        title: `Edit ${client.name}`,
        client,
        clientAssets: assetData?.clientAssets || [],
        possibleAssetMatches: assetData?.possibleAssetMatches || [],
        assetStatusLabels: assetData?.assetStatusLabels || {},
      });
    } catch (error) {
      clientLogger.error('Failed to load edit client page', { error: String(error) });
      next(error);
    }
  };

  update = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const id = String(req.params.id);
      const tenantId = req.tenantId;
      const isSuper = req.user?.role === 'SUPER_ADMIN';

      if (!tenantId && !isSuper) {
        res.redirect('/auth/login');
        return;
      }

      const result = await ClientService.updateClient(id, tenantId || null, isSuper, req.body);
      if (!result.success) {
        req.flash('error', result.error || 'Failed to update client.');
        res.redirect(result.redirectBack ? `/clients/${id}/edit` : '/clients');
        return;
      }

      await ActionLogService.record(req, {
        action: AuditAction.UPDATE,
        entityType: 'client',
        entityId: id,
        description: `Updated client details for "${result.name}"`,
      });

      req.flash('success', `Client "${result.name}" updated successfully.`);
      res.redirect('/clients');
    } catch (error) {
      clientLogger.error('Failed to update client', { error: String(error) });
      next(error);
    }
  };

  toggleStatus = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const id = String(req.params.id);
      const tenantId = req.tenantId;
      const isSuper = req.user?.role === 'SUPER_ADMIN';

      if (!tenantId && !isSuper) {
        res.redirect('/auth/login');
        return;
      }

      const result = await ClientService.toggleClientStatus(id, tenantId || null, isSuper);
      if (!result.success) {
        req.flash('error', 'Client not found.');
        res.redirect('/clients');
        return;
      }

      await ActionLogService.record(req, {
        action: AuditAction.UPDATE,
        entityType: 'client',
        entityId: id,
        description: `Toggled status of client "${result.clientName}" to ${result.newStatus ? 'Active' : 'Inactive'}`,
      });

      req.flash('success', `Client "${result.clientName}" is now ${result.newStatus ? 'active' : 'inactive'}.`);
      res.redirect('/clients');
    } catch (error) {
      clientLogger.error('Failed to toggle client status', { error: String(error) });
      next(error);
    }
  };
}

export default new ClientController();
