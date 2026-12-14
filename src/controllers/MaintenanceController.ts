// ══════════════════════════════════════════════════════════════════════
// Maintenance Controller (Thin HTTP Layer)
// ══════════════════════════════════════════════════════════════════════

import { Request, Response, NextFunction } from 'express';
import { AuditAction, TaxPricingMode } from '../models/types';
import { MaintenanceService } from '../services/maintenance.service';
import ActionLogService from '../services/actionLog.service';
import { extractPaginationParams, calculatePagination } from '../utils/pagination';
import {
  formatKES,
  getTenantDefaultTaxType,
  resolveDocumentTaxMeta,
  TAX_CLASSIFICATION_OPTIONS,
} from '../utils/taxCalculator';
import logger from '../utils/logger';

const maintLogger = logger.child('MaintenanceController');

export class MaintenanceController {
  index = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const isSuper = req.user?.role === 'SUPER_ADMIN';
      const tenantId = req.tenantId;
      if (!tenantId && !isSuper) {
        res.redirect('/auth/login');
        return;
      }

      const params = extractPaginationParams(req, 10);
      const data = await MaintenanceService.listSchedules({
        user: req.user,
        tenantId,
        search: params.search,
        startDate: params.startDate || undefined,
        endDate: params.endDate || undefined,
        status: params.status || undefined,
        limit: params.limit,
        offset: params.offset,
      });

      const pagination = calculatePagination(data.total, params, req);

      res.render('pages/maintenance/index', {
        title: 'Maintenance & recurring contracts',
        schedules: data.schedules,
        clients: data.clients,
        projects: data.projects,
        frequencies: data.frequencies,
        stats: data.stats,
        pagination,
        filters: params,
        defaultTaxType: getTenantDefaultTaxType(req.tenant),
        defaultPricingMode: TaxPricingMode.EXCLUSIVE,
        taxClassificationOptions: TAX_CLASSIFICATION_OPTIONS,
        resolveDocumentTaxMeta,
        formatKES,
      });
    } catch (error) {
      maintLogger.error('Failed to list maintenance schedules', { error: String(error) });
      next(error);
    }
  };

  create = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const result = await MaintenanceService.createSchedule({
        user: req.user,
        tenantId: req.tenantId,
        body: req.body || {},
      });

      if (!result.success) {
        if (result.redirectToLogin) {
          res.redirect('/auth/login');
          return;
        }
        req.flash('error', result.error || 'Failed to schedule maintenance contract.');
        res.redirect('/maintenance');
        return;
      }

      req.flash('success', result.successMessage || 'Maintenance contract scheduled successfully.');
      res.redirect('/maintenance');
    } catch (error) {
      maintLogger.error('Failed to create maintenance schedule', { error: String(error) });
      next(error);
    }
  };

  getContractInvoices = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const invoices = await MaintenanceService.getContractInvoices(
        String(req.params.id),
        req.tenantId,
        req.user?.role === 'SUPER_ADMIN'
      );
      res.json({ success: true, invoices });
    } catch (error) {
      maintLogger.error('Failed to get contract invoices', { error: String(error) });
      next(error);
    }
  };

  triggerAutoBilling = async (req: Request, res: Response, _next: NextFunction): Promise<void> => {
    try {
      const result = await MaintenanceService.triggerAutoBilling(req.tenantId);

      if (result.invoicesGenerated > 0 || result.remindersSent > 0) {
        req.flash(
          'success',
          `Automated billing completed: Generated ${result.invoicesGenerated} invoice(s), sent ${result.emailsSent} email(s) and ${result.whatsappSent} WhatsApp message(s) with payment links.`
        );
      } else {
        req.flash(
          'info',
          `Automated billing checked ${result.schedulesChecked} recurring contract(s). No contracts or reminders are currently due.`
        );
      }
      res.redirect('/maintenance');
    } catch (error) {
      maintLogger.error('Failed to trigger auto billing', { error: String(error) });
      req.flash('error', 'Failed to trigger automated billing engine.');
      res.redirect('/maintenance');
    }
  };

  generateInvoiceNow = async (req: Request, res: Response, _next: NextFunction): Promise<void> => {
    try {
      const result = await MaintenanceService.generateInvoiceNow(String(req.params.id), req.tenantId);

      if (result.success) {
        const channels: string[] = [];
        if (result.emailSent) channels.push('email');
        if (result.whatsappSent) channels.push('WhatsApp');
        const sentNote = channels.length > 0 ? ` and sent via ${channels.join(' & ')}` : '';
        req.flash(
          'success',
          `Invoice ${result.invoiceNumber} generated${sentNote}. Cadence has been advanced to the next cycle.`
        );
      } else {
        req.flash('error', result.error || 'Failed to generate recurring invoice.');
      }
      res.redirect('/maintenance');
    } catch (error) {
      maintLogger.error('Failed to generate invoice for contract', { error: String(error) });
      req.flash('error', 'Error generating invoice.');
      res.redirect('/maintenance');
    }
  };

  showEdit = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const outcome = await MaintenanceService.getEditFormData({
        user: req.user,
        tenantId: req.tenantId,
        id: String(req.params.id),
      });

      if (outcome.status === 'LOGIN_REQUIRED') {
        res.redirect('/auth/login');
        return;
      }
      if (outcome.status === 'ERROR') {
        req.flash('error', outcome.error);
        res.redirect('/maintenance');
        return;
      }

      res.render('pages/maintenance/edit', {
        title: `Edit ${outcome.schedule.title}`,
        schedule: outcome.schedule,
        clients: outcome.clients,
        projects: outcome.projects,
        frequencies: outcome.frequencies,
        statuses: outcome.statuses,
        taxMeta: resolveDocumentTaxMeta(outcome.schedule),
        taxClassificationOptions: TAX_CLASSIFICATION_OPTIONS,
        formatKES,
      });
    } catch (error) {
      maintLogger.error('Failed to load edit maintenance contract page', { error: String(error) });
      next(error);
    }
  };

  update = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const id = String(req.params.id);
      const outcome = await MaintenanceService.updateSchedule({
        user: req.user,
        tenantId: req.tenantId,
        id,
        body: req.body || {},
      });

      if (outcome.status === 'LOGIN_REQUIRED') {
        res.redirect('/auth/login');
        return;
      }
      if (outcome.status === 'NOT_FOUND' || outcome.status === 'UPDATE_FAILED') {
        req.flash('error', outcome.error || 'Maintenance contract not found.');
        res.redirect('/maintenance');
        return;
      }
      if (outcome.status === 'VALIDATION_ERROR') {
        req.flash('error', outcome.error || 'Invalid input.');
        res.redirect(`/maintenance/${id}/edit`);
        return;
      }

      const existing = outcome.existing!;
      const updated = outcome.updated!;

      await ActionLogService.record(req, {
        action: AuditAction.UPDATE,
        entityType: 'MAINTENANCE_SCHEDULE',
        entityId: id,
        description: `Updated maintenance contract "${updated.title}"`,
        metadata: {
          before: {
            title: existing.title,
            clientId: existing.clientId,
            projectId: existing.projectId,
            frequency: existing.frequency,
            intervalMonths: existing.intervalMonths,
            status: existing.status,
            chargeAmount: existing.chargeAmount,
            taxType: existing.taxType,
            taxRate: existing.taxRate,
            pricingMode: existing.pricingMode,
            nextDueDate: existing.nextDueDate,
          },
          after: {
            title: updated.title,
            clientId: updated.clientId,
            projectId: updated.projectId,
            frequency: updated.frequency,
            intervalMonths: updated.intervalMonths,
            status: updated.status,
            chargeAmount: updated.chargeAmount,
            taxType: updated.taxType,
            taxRate: updated.taxRate,
            pricingMode: updated.pricingMode,
            nextDueDate: updated.nextDueDate,
          },
        },
      });

      req.flash('success', `Maintenance contract "${updated.title}" updated successfully.`);
      res.redirect('/maintenance');
    } catch (error) {
      maintLogger.error('Failed to update maintenance contract', { error: String(error) });
      next(error);
    }
  };

  toggleStatus = async (req: Request, res: Response, _next: NextFunction): Promise<void> => {
    try {
      const id = String(req.params.id);
      const outcome = await MaintenanceService.toggleStatus({
        user: req.user,
        tenantId: req.tenantId,
        id,
      });

      if (!outcome.success) {
        req.flash('error', outcome.error);
        res.redirect('/maintenance');
        return;
      }

      await ActionLogService.record(req, {
        action: AuditAction.UPDATE,
        entityType: 'MAINTENANCE_SCHEDULE',
        entityId: id,
        description: `Changed contract "${outcome.schedule.title}" status from ${outcome.schedule.status} to ${outcome.nextStatus}`,
        metadata: { previousStatus: outcome.schedule.status, newStatus: outcome.nextStatus },
      });

      req.flash('success', `Contract status updated to ${outcome.nextStatus}.`);
      res.redirect('/maintenance');
    } catch {
      req.flash('error', 'Failed to update contract status.');
      res.redirect('/maintenance');
    }
  };

  deleteSchedule = async (req: Request, res: Response, _next: NextFunction): Promise<void> => {
    try {
      const id = String(req.params.id);
      const access = await MaintenanceService.verifyScheduleAccess({
        user: req.user,
        tenantId: req.tenantId,
        id,
      });
      if (!access.schedule) {
        req.flash('error', access.denied ? 'Permission denied.' : 'Contract not found.');
        res.redirect('/maintenance');
        return;
      }

      await ActionLogService.record(req, {
        action: AuditAction.DELETE,
        entityType: 'MAINTENANCE_SCHEDULE',
        entityId: id,
        description: `Deleted maintenance contract "${access.schedule.title}"`,
        metadata: {
          title: access.schedule.title,
          clientId: access.schedule.clientId,
          chargeAmount: access.schedule.chargeAmount,
          frequency: access.schedule.frequency,
        },
      });

      await MaintenanceService.deleteVerifiedSchedule(id, access.schedule.tenantId);
      req.flash('success', 'Maintenance contract deleted.');
      res.redirect('/maintenance');
    } catch {
      req.flash('error', 'Failed to delete contract.');
      res.redirect('/maintenance');
    }
  };
}

export default new MaintenanceController();
