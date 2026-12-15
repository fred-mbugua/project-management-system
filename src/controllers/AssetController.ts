// ══════════════════════════════════════════════════════════════════════
// Project Asset Controller (Thin HTTP Layer)
// ══════════════════════════════════════════════════════════════════════

import { Request, Response, NextFunction } from 'express';
import { AssetService } from '../services/asset.service';
import { AssetTransferService } from '../services/assetTransfer.service';
import { buildContentDisposition } from '../utils/filePreview';
import ActionLogService from '../services/actionLog.service';
import { AuditAction } from '../models/types';
import { extractPaginationParams, calculatePagination } from '../utils/pagination';
import { formatKES } from '../utils/taxCalculator';

const qs = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
const assetUrl = (id: string): string => `/assets/${encodeURIComponent(id)}`;

/** Only same-site relative paths are followed after an action (no open redirects). */
function safeBack(req: Request, fallback: string): string {
  const back = qs(req.body?.returnTo);
  return /^\/(assets|projects|clients)(\/[A-Za-z0-9_\-/]*)?(\?[A-Za-z0-9_=&\-]*)?$/.test(back) ? back : fallback;
}

function handleFailure(req: Request, res: Response, outcome: { status: string; error?: string }, back: string): boolean {
  if (outcome.status === 'OK') return false;
  if (outcome.status === 'LOGIN_REQUIRED') {
    res.redirect('/auth/login');
    return true;
  }
  req.flash(
    'error',
    outcome.status === 'NOT_FOUND'
      ? 'That asset was not found.'
      : outcome.status === 'FORBIDDEN'
        ? 'You can only manage assets on projects assigned to you.'
        : outcome.error || 'The request could not be completed.'
  );
  res.redirect(back);
  return true;
}

/** The import page script sends Accept: application/json and shows progress itself. */
function wantsJson(req: Request): boolean {
  return Boolean(req.xhr || req.headers.accept?.includes('application/json'));
}

/** Redirect a form post, or tell the import page script where to go next. */
function importReply(req: Request, res: Response, url: string, error?: string): void {
  if (wantsJson(req)) {
    if (error) res.status(400).json({ ok: false, message: error, redirect: url });
    else res.json({ ok: true, redirect: url });
    return;
  }
  if (error) req.flash('error', error);
  res.redirect(url);
}

export class AssetController {
  index = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!req.tenantId) {
        req.flash('error', 'Open a workspace to manage its assets.');
        res.redirect('/dashboard');
        return;
      }
      const params = extractPaginationParams(req, 20);
      const filters = {
        search: params.search,
        ownership: qs(req.query.ownership),
        status: qs(req.query.status),
        projectId: qs(req.query.projectId),
        clientId: qs(req.query.clientId),
        label: qs(req.query.label),
      };
      const result = await AssetService.list({ user: req.user, tenantId: req.tenantId, ...filters, limit: params.limit, offset: params.offset });
      res.render('pages/assets/index', {
        title: 'Assets',
        ...result,
        filters,
        pagination: calculatePagination(result.total, params, req),
        query: req.query,
      });
    } catch (error) {
      next(error);
    }
  };

  showNew = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!req.tenantId) {
        res.redirect('/assets');
        return;
      }
      const data = await AssetService.formData(req.user, req.tenantId);
      res.render('pages/assets/form', {
        title: 'Add asset',
        asset: null,
        preset: { projectId: qs(req.query.projectId), clientId: qs(req.query.clientId), ownership: qs(req.query.ownership) },
        ...data,
      });
    } catch (error) {
      next(error);
    }
  };

  create = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      if ((req as any).isSubscriptionCancelled) {
        req.flash('error', 'Your subscription is cancelled. Adding records is disabled until your subscription is renewed.');
        res.redirect('/subscription/pay');
        return;
      }
      const outcome = await AssetService.create({ user: req.user, tenantId: req.tenantId, body: req.body || {} });
      if (handleFailure(req, res, outcome, '/assets/new')) return;
      if (outcome.status !== 'OK') return;

      await ActionLogService.record(req, {
        action: AuditAction.CREATE,
        entityType: 'ASSET',
        entityId: outcome.asset.id,
        description: `Added asset "${outcome.asset.name}"${outcome.asset.assetTag ? ` (${outcome.asset.assetTag})` : ''}`,
        metadata: { ownership: outcome.asset.ownership, expenseRecorded: outcome.expenseRecorded },
      });
      if (outcome.expenseError) {
        req.flash('warning', `Asset saved, but the expense was not recorded: ${outcome.expenseError}`);
      } else {
        req.flash('success', outcome.expenseRecorded ? 'Asset saved and recorded as a project expense.' : 'Asset saved.');
      }
      res.redirect(assetUrl(outcome.asset.id));
    } catch (error) {
      next(error);
    }
  };

  show = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const outcome = await AssetService.getDetail({ user: req.user, tenantId: req.tenantId, assetId: String(req.params.id) });
      if (handleFailure(req, res, outcome, '/assets')) return;
      if (outcome.status !== 'OK') return;
      res.render('pages/assets/show', { title: outcome.asset.name, ...outcome, formatKES });
    } catch (error) {
      next(error);
    }
  };

  showEdit = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const outcome = await AssetService.getForEdit({ user: req.user, tenantId: req.tenantId, assetId: String(req.params.id) });
      if (handleFailure(req, res, outcome, '/assets')) return;
      if (outcome.status !== 'OK') return;
      res.render('pages/assets/form', { title: 'Edit asset', preset: {}, ...outcome });
    } catch (error) {
      next(error);
    }
  };

  update = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const id = String(req.params.id);
      const outcome = await AssetService.update({ user: req.user, tenantId: req.tenantId, assetId: id, body: req.body || {} });
      if (handleFailure(req, res, outcome, outcome.status === 'VALIDATION_ERROR' ? `${assetUrl(id)}/edit` : '/assets')) return;
      if (outcome.status !== 'OK') return;
      await ActionLogService.record(req, {
        action: AuditAction.UPDATE,
        entityType: 'ASSET',
        entityId: id,
        description: `Updated asset "${outcome.asset.name}"`,
      });
      req.flash('success', 'Asset updated.');
      res.redirect(assetUrl(id));
    } catch (error) {
      next(error);
    }
  };

  private action(kind: 'assign' | 'release' | 'returnToClient', verb: string) {
    return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      try {
        const id = String(req.params.id);
        const outcome = await AssetService[kind]({ user: req.user, tenantId: req.tenantId, assetId: id, body: req.body || {} });
        const back = safeBack(req, assetUrl(id));
        if (handleFailure(req, res, outcome, back)) return;
        if (outcome.status !== 'OK') return;
        await ActionLogService.record(req, {
          action: AuditAction.UPDATE,
          entityType: 'ASSET',
          entityId: id,
          description: `${verb} asset "${outcome.asset.name}"`,
        });
        req.flash('success', `${verb} ${outcome.asset.name}.`);
        res.redirect(back);
      } catch (error) {
        next(error);
      }
    };
  }

  assign = this.action('assign', 'Assigned');
  release = this.action('release', 'Brought back');
  returnToClient = this.action('returnToClient', 'Returned to client:');

  delete = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const id = String(req.params.id);
      const outcome = await AssetService.delete({ user: req.user, tenantId: req.tenantId, assetId: id });
      if (handleFailure(req, res, outcome, assetUrl(id))) return;
      if (outcome.status !== 'OK') return;
      await ActionLogService.record(req, {
        action: AuditAction.DELETE,
        entityType: 'ASSET',
        entityId: id,
        description: `Deleted asset "${outcome.asset.name}"`,
      });
      req.flash('success', 'Asset deleted.');
      res.redirect('/assets');
    } catch (error) {
      next(error);
    }
  };

  // ── Import / export ────────────────────────────────────────────────

  export = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!req.tenantId) {
        res.redirect('/assets');
        return;
      }
      const format = ['csv', 'xlsx', 'pdf'].includes(qs(req.query.format)) ? qs(req.query.format) : 'csv';
      const filters = {
        search: qs(req.query.q) || undefined,
        ownership: qs(req.query.ownership) || undefined,
        status: qs(req.query.status) || undefined,
        projectId: qs(req.query.projectId) || undefined,
        clientId: qs(req.query.clientId) || undefined,
        label: qs(req.query.label) || undefined,
      };
      const file = await AssetTransferService.export({
        user: req.user,
        tenantId: req.tenantId,
        tenantName: (req as any).tenant?.name,
        format,
        filters,
      });
      await ActionLogService.record(req, {
        action: AuditAction.EXPORT,
        entityType: 'ASSET',
        entityId: req.tenantId,
        description: `Exported ${file.count} asset(s) as ${format.toUpperCase()}`,
        metadata: { format, filters },
      });
      res.setHeader('Content-Type', file.contentType);
      res.setHeader('Content-Disposition', buildContentDisposition('attachment', file.fileName));
      res.setHeader('Cache-Control', 'private, no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.send(file.buffer);
    } catch (error) {
      next(error);
    }
  };

  template = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const file = AssetTransferService.template(qs(req.query.format) === 'xlsx' ? 'xlsx' : 'csv');
      res.setHeader('Content-Type', file.contentType);
      res.setHeader('Content-Disposition', buildContentDisposition('attachment', file.fileName));
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.send(file.buffer);
    } catch (error) {
      next(error);
    }
  };

  showImport = async (_req: Request, res: Response): Promise<void> => {
    res.render('pages/assets/import', { title: 'Import assets', preview: null });
  };

  uploadImport = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!req.tenantId) {
        importReply(req, res, '/assets');
        return;
      }
      if (!req.file) {
        importReply(req, res, '/assets/import', 'Choose a .csv or .xlsx file to import.');
        return;
      }
      const outcome = await AssetTransferService.preview({
        user: req.user,
        tenantId: req.tenantId,
        fileName: req.file.originalname,
        buffer: req.file.buffer,
        options: {
          onDuplicate: qs(req.body?.onDuplicate) === 'update' ? 'update' : 'skip',
          autoTag: ['on', 'true', '1'].includes(qs(req.body?.autoTag)),
        },
      });
      if (outcome.status !== 'OK') {
        importReply(req, res, '/assets/import', outcome.error);
        return;
      }
      importReply(req, res, `/assets/import/${encodeURIComponent(outcome.importId)}`);
    } catch (error) {
      if (wantsJson(req)) {
        res.status(500).json({ ok: false, message: 'Something went wrong while checking the file. Please try again.' });
        return;
      }
      next(error);
    }
  };

  showImportPreview = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!req.tenantId) {
        res.redirect('/assets');
        return;
      }
      const preview = await AssetTransferService.getPreview({ user: req.user, tenantId: req.tenantId, importId: String(req.params.importId) });
      if (!preview) {
        req.flash('error', 'That import has expired. Upload the file again.');
        res.redirect('/assets/import');
        return;
      }
      res.render('pages/assets/import', { title: 'Import assets', preview });
    } catch (error) {
      next(error);
    }
  };

  confirmImport = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!req.tenantId) {
        importReply(req, res, '/assets');
        return;
      }
      const importId = String(req.params.importId);
      const outcome = await AssetTransferService.confirm({ user: req.user, tenantId: req.tenantId, importId });
      if (outcome.status !== 'OK') {
        importReply(
          req,
          res,
          outcome.status === 'NOT_FOUND' ? '/assets/import' : `/assets/import/${encodeURIComponent(importId)}`,
          outcome.status === 'NOT_FOUND' ? 'That import has expired. Upload the file again.' : outcome.error || 'The import failed.'
        );
        return;
      }
      await ActionLogService.record(req, {
        action: AuditAction.IMPORT,
        entityType: 'ASSET',
        entityId: importId,
        description: `Imported assets: ${outcome.created} added, ${outcome.updated} updated`,
        metadata: { created: outcome.created, updated: outcome.updated },
      });
      req.flash('success', `Import complete: ${outcome.created} added, ${outcome.updated} updated.`);
      importReply(req, res, '/assets');
    } catch (error) {
      if (wantsJson(req)) {
        res.status(500).json({ ok: false, message: 'Something went wrong while importing. Nothing was saved; please try again.' });
        return;
      }
      next(error);
    }
  };


  /** Confirm that unlinked client assets belong to a client (from the client page). */
  linkClient = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const clientId = String(req.params.clientId);
      const linked = await AssetService.linkToClient({ tenantId: req.tenantId, clientId, assetIds: req.body?.assetIds });
      if (linked > 0) {
        await ActionLogService.record(req, {
          action: AuditAction.UPDATE,
          entityType: 'CLIENT',
          entityId: clientId,
          description: `Linked ${linked} client-issued asset(s) to client`,
        });
      }
      req.flash(linked > 0 ? 'success' : 'warning', linked > 0 ? `${linked} asset(s) linked to this client.` : 'No assets were linked.');
      res.redirect(`/clients/${encodeURIComponent(clientId)}/edit`);
    } catch (error) {
      next(error);
    }
  };
}

export default new AssetController();
