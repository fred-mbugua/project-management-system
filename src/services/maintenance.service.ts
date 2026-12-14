// ══════════════════════════════════════════════════════════════════════
// Maintenance Contracts & Recurring Schedules Service
// ══════════════════════════════════════════════════════════════════════

import {
  MaintenanceFrequency,
  MaintenanceStatus,
  TaxPricingMode,
  TaxType,
  UserRole,
} from '../models/types';
import { MaintenanceModel, MaintenanceContractDetail } from '../models/maintenance.model';
import { ClientModel } from '../models/client.model';
import { ProjectModel } from '../models/project.model';
import { TenantModel } from '../models/tenant.model';
import { recurringBillingService } from './recurringBilling.service';
import { isAssignedProjectsOnly } from '../middleware/rbac';
import {
  getTaxRateForType,
  normalizePricingMode,
  normalizeTaxClassification,
} from '../utils/taxCalculator';
import {
  FREQUENCY_DEFAULT_MONTHS,
  formatUtcDisplayDate,
  parseCalendarDate,
} from '../utils/billingSchedule';

const VALID_FREQUENCIES = new Set<string>(Object.values(MaintenanceFrequency));
const VALID_STATUSES = new Set<string>(Object.values(MaintenanceStatus));

function parseDateValue(raw: unknown): Date | null {
  return parseCalendarDate(raw);
}

export class MaintenanceService {
  static async verifyScheduleAccess(params: {
    user: any;
    tenantId?: string;
    id: string;
  }): Promise<{ schedule: MaintenanceContractDetail | null; isSuper: boolean; denied: boolean }> {
    const isSuper = params.user?.role === UserRole.SUPER_ADMIN;
    const tenantId = params.tenantId;

    if (!tenantId && !isSuper) {
      return { schedule: null, isSuper, denied: true };
    }

    const schedule = await MaintenanceModel.findByIdAndTenant(
      params.id,
      isSuper ? null : (tenantId || null)
    );
    if (!schedule) {
      return { schedule: null, isSuper, denied: false };
    }

    if (params.user && isAssignedProjectsOnly(params.user)) {
      if (!schedule.projectId) {
        return { schedule: null, isSuper, denied: true };
      }
      const assigned = await ProjectModel.isUserAssignedToProject(schedule.projectId, params.user.id);
      if (!assigned) {
        return { schedule: null, isSuper, denied: true };
      }
    }

    return { schedule, isSuper, denied: false };
  }

  static async listSchedules(params: {
    user: any;
    tenantId?: string;
    search?: string;
    startDate?: string;
    endDate?: string;
    status?: string;
    limit: number;
    offset: number;
  }) {
    const isSuper = params.user?.role === 'SUPER_ADMIN';
    const filterTenantId = params.tenantId && !isSuper ? params.tenantId : null;
    const isScoped = params.user ? isAssignedProjectsOnly(params.user) : false;
    const scopedUserId = isScoped && params.user ? params.user.id : null;
    const validStatus = params.status && VALID_STATUSES.has(params.status) ? params.status : undefined;

    const [paginated, clients, projects, statData] = await Promise.all([
      MaintenanceModel.findPaginatedWithInvoices({
        tenantId: filterTenantId,
        scopedUserId,
        search: params.search,
        startDate: params.startDate,
        endDate: params.endDate,
        status: validStatus,
        limit: params.limit,
        offset: params.offset,
      }),
      ClientModel.findActiveForSelect(params.tenantId || null),
      ProjectModel.findActiveForSelect(params.tenantId || null, scopedUserId),
      MaintenanceModel.getStats(params.tenantId || null),
    ]);

    return {
      schedules: paginated.rows,
      total: paginated.total,
      clients,
      projects,
      frequencies: Object.values(MaintenanceFrequency),
      stats: {
        activeCount: statData.active_count || 0,
        totalMRR: parseFloat(statData.total_mrr || 0),
        totalSchedules: statData.total_schedules || 0,
      },
    };
  }

  static async createSchedule(params: {
    user: any;
    tenantId?: string;
    body: Record<string, any>;
  }): Promise<{
    success: boolean;
    redirectToLogin?: boolean;
    error?: string;
    successMessage?: string;
  }> {
    const isSuper = params.user?.role === 'SUPER_ADMIN';
    let tenantId = params.tenantId;
    if (!tenantId && isSuper) {
      tenantId = (await TenantModel.findFirstActiveId()) || undefined;
    }
    if (!tenantId) {
      return { success: false, redirectToLogin: true };
    }

    const {
      title,
      clientId,
      projectId,
      frequency,
      intervalMonths,
      chargeAmount,
      taxType: rawTaxType,
      pricingMode: rawPricingMode,
      taxRate,
      startDate,
      nextDueDate,
      endDate,
      autoSendEmail,
      autoSendWhatsapp,
      notes,
      generatePastInvoices,
    } = params.body;

    const trimmedTitle = typeof title === 'string' ? title.trim() : '';
    const cleanClientId = typeof clientId === 'string' ? clientId.trim() : '';
    const cleanProjectId = typeof projectId === 'string' && projectId.trim() !== '' ? projectId.trim() : null;

    if (
      !trimmedTitle ||
      !cleanClientId ||
      chargeAmount === undefined ||
      chargeAmount === null ||
      String(chargeAmount).trim() === '' ||
      (!startDate && !nextDueDate)
    ) {
      return {
        success: false,
        error: 'Title, Client, Retainer Amount, and Billing Start Date are required.',
      };
    }

    if (trimmedTitle.length > 255) {
      return { success: false, error: 'Contract title must be 255 characters or less.' };
    }

    const clientBelongs = await ClientModel.existsForTenant(cleanClientId, tenantId);
    if (!clientBelongs) {
      return { success: false, error: 'Selected client does not belong to this organization.' };
    }

    if (cleanProjectId) {
      const projectBelongs = await ProjectModel.existsForTenant(cleanProjectId, tenantId);
      if (!projectBelongs) {
        return { success: false, error: 'Selected project does not belong to this organization.' };
      }
      if (params.user && isAssignedProjectsOnly(params.user)) {
        const assigned = await ProjectModel.isUserAssignedToProject(cleanProjectId, params.user.id);
        if (!assigned) {
          return {
            success: false,
            error: 'You can only create maintenance contracts for projects assigned to you.',
          };
        }
      }
    } else if (params.user && isAssignedProjectsOnly(params.user)) {
      return {
        success: false,
        error: 'A linked assigned project is required for your account scope.',
      };
    }

    const rawFrequency =
      typeof frequency === 'string' && frequency.trim() !== ''
        ? frequency.trim().toUpperCase()
        : MaintenanceFrequency.MONTHLY;
    if (!VALID_FREQUENCIES.has(rawFrequency)) {
      return { success: false, error: 'Invalid billing cadence selected.' };
    }
    const parsedFrequency = rawFrequency as MaintenanceFrequency;

    let parsedInterval = FREQUENCY_DEFAULT_MONTHS[parsedFrequency] ?? 1;
    if (parsedFrequency === MaintenanceFrequency.CUSTOM) {
      const rawInt = parseInt(String(intervalMonths || ''), 10);
      if (!Number.isFinite(rawInt) || rawInt < 1 || rawInt > 120) {
        return {
          success: false,
          error: 'Custom interval months must be a whole number between 1 and 120.',
        };
      }
      parsedInterval = rawInt;
    }

    const parsedCharge = Number(chargeAmount);
    if (!Number.isFinite(parsedCharge) || parsedCharge < 0) {
      return { success: false, error: 'Retainer amount must be a valid non-negative number.' };
    }

    const hasExplicitTaxType =
      typeof rawTaxType === 'string' && rawTaxType.trim() !== '';
    let parsedTaxType: TaxType;
    let parsedTaxRate: number;

    if (hasExplicitTaxType) {
      parsedTaxType = normalizeTaxClassification(rawTaxType);
      parsedTaxRate = getTaxRateForType(parsedTaxType);
    } else {
      parsedTaxRate =
        taxRate === undefined || taxRate === null || String(taxRate).trim() === '' ? 16 : Number(taxRate);
      if (!Number.isFinite(parsedTaxRate) || parsedTaxRate < 0 || parsedTaxRate > 100) {
        return { success: false, error: 'Tax / VAT rate must be between 0% and 100%.' };
      }
      parsedTaxType =
        parsedTaxRate === 0
          ? TaxType.EXEMPT
          : parsedTaxRate === 16
            ? TaxType.VAT_16
            : TaxType.CUSTOM;
    }

    const parsedPricingMode: TaxPricingMode = normalizePricingMode(rawPricingMode);

    const willAutoEmail = autoSendEmail === 'on' || autoSendEmail === true || autoSendEmail === 'true';
    const willAutoWhatsapp = autoSendWhatsapp === 'on' || autoSendWhatsapp === true || autoSendWhatsapp === 'true';

    const startDt = parseDateValue(startDate || nextDueDate);
    if (!startDt) {
      return { success: false, error: 'Enter a valid billing start date.' };
    }

    let endDt: Date | null = null;
    if (endDate !== undefined && endDate !== null && String(endDate).trim() !== '') {
      endDt = parseDateValue(endDate);
      if (!endDt) {
        return { success: false, error: 'Enter a valid contract end date.' };
      }
      if (endDt < startDt) {
        return { success: false, error: 'Contract end date cannot be earlier than the billing start date.' };
      }
    }

    const billingCalc = recurringBillingService.calculateBillingCycles(
      startDt,
      parsedFrequency,
      parsedInterval,
      endDt
    );

    const willGeneratePast =
      generatePastInvoices === 'on' || generatePastInvoices === true || generatePastInvoices === 'true';

    const parsedExplicitNextDue = parseDateValue(nextDueDate);
    const canUseExplicitNextDue =
      !willGeneratePast &&
      parsedExplicitNextDue !== null &&
      parsedExplicitNextDue.getTime() >= startDt.getTime() &&
      (!endDt || parsedExplicitNextDue.getTime() <= endDt.getTime());

    const effectiveNextDueDate =
      billingCalc.upcomingCycles.length > 0
        ? (canUseExplicitNextDue && parsedExplicitNextDue ? parsedExplicitNextDue : billingCalc.upcomingCycles[0].dueDate)
        : billingCalc.nextDueDate || parsedExplicitNextDue || startDt;

    const cleanNotes = typeof notes === 'string' && notes.trim() !== '' ? notes.trim() : null;

    const scheduleId = await MaintenanceModel.createSchedule({
      tenantId,
      clientId: cleanClientId,
      projectId: cleanProjectId,
      title: trimmedTitle,
      frequency: parsedFrequency,
      intervalMonths: parsedInterval,
      chargeAmount: parsedCharge,
      taxType: parsedTaxType,
      taxRate: parsedTaxRate,
      pricingMode: parsedPricingMode,
      startDate: startDt,
      nextDueDate: effectiveNextDueDate,
      endDate: endDt,
      autoSendEmail: willAutoEmail,
      autoSendWhatsapp: willAutoWhatsapp,
      notes: cleanNotes,
    });

    let accruedCount = 0;
    let accruedInvoiceNumbers: string[] = [];

    if (willGeneratePast && billingCalc.elapsedCycles.length > 0) {
      const accruedRes = await recurringBillingService.generateAccruedInvoices(
        scheduleId,
        tenantId,
        billingCalc.elapsedCycles
      );
      accruedCount = accruedRes.generatedCount;
      accruedInvoiceNumbers = accruedRes.invoices.map((inv: any) => inv.invoice_number);

      if (accruedCount > 0 && billingCalc.upcomingCycles.length === 0 && endDt) {
        await MaintenanceModel.updateStatus(scheduleId, tenantId, MaintenanceStatus.COMPLETED);
      }
    }

    const formattedNextDue = formatUtcDisplayDate(effectiveNextDueDate);

    const successMessage =
      accruedCount > 0
        ? `Recurring maintenance contract scheduled successfully! Generated ${accruedCount} accrued past invoice(s) (${accruedInvoiceNumbers.join(', ')}) with their respective due dates. Next automated cycle is scheduled for ${formattedNextDue}.`
        : `Recurring maintenance contract scheduled successfully. Invoices will be auto-generated according to your cadence (Next Due: ${formattedNextDue}).`;

    return { success: true, successMessage };
  }

  static async getContractInvoices(scheduleId: string, tenantId: string | undefined, isSuper: boolean) {
    const effectiveTenantId = tenantId && !isSuper ? tenantId : null;
    return MaintenanceModel.findInvoicesByScheduleId(scheduleId, effectiveTenantId);
  }

  static async triggerAutoBilling(tenantId?: string) {
    return recurringBillingService.runAutoBilling(tenantId || undefined);
  }

  static async generateInvoiceNow(scheduleId: string, tenantId?: string) {
    return recurringBillingService.generateSingleInvoice(scheduleId, tenantId || undefined);
  }

  static async getEditFormData(params: { user: any; tenantId?: string; id: string }) {
    const access = await this.verifyScheduleAccess(params);
    if (access.denied && !params.tenantId && !access.isSuper) {
      return { status: 'LOGIN_REQUIRED' as const };
    }
    if (!access.schedule) {
      return {
        status: 'ERROR' as const,
        error: access.denied
          ? 'You do not have permission to edit this maintenance contract.'
          : 'Maintenance contract not found.',
      };
    }

    const schedule = access.schedule;
    const isScoped = params.user ? isAssignedProjectsOnly(params.user) : false;
    const scopedUserId = isScoped && params.user ? params.user.id : null;

    const [clients, projects] = await Promise.all([
      ClientModel.findForEditSelect(schedule.tenantId, schedule.clientId),
      ProjectModel.findForEditSelect(schedule.tenantId, schedule.projectId || null, scopedUserId),
    ]);

    return {
      status: 'OK' as const,
      schedule,
      clients,
      projects,
      frequencies: Object.values(MaintenanceFrequency),
      statuses: Object.values(MaintenanceStatus),
    };
  }

  static async updateSchedule(params: {
    user: any;
    tenantId?: string;
    id: string;
    body: Record<string, any>;
  }): Promise<{
    status: 'LOGIN_REQUIRED' | 'NOT_FOUND' | 'VALIDATION_ERROR' | 'UPDATE_FAILED' | 'OK';
    error?: string;
    existing?: MaintenanceContractDetail;
    updated?: MaintenanceContractDetail;
  }> {
    const access = await this.verifyScheduleAccess({
      user: params.user,
      tenantId: params.tenantId,
      id: params.id,
    });

    if (access.denied && !params.tenantId && !access.isSuper) {
      return { status: 'LOGIN_REQUIRED' };
    }
    if (!access.schedule) {
      return {
        status: 'NOT_FOUND',
        error: access.denied
          ? 'You do not have permission to update this maintenance contract.'
          : 'Maintenance contract not found.',
      };
    }

    const existing = access.schedule;
    const {
      title,
      clientId,
      projectId,
      frequency,
      intervalMonths,
      status,
      chargeAmount,
      taxType: rawTaxType,
      pricingMode: rawPricingMode,
      taxRate,
      startDate,
      nextDueDate,
      endDate,
      notifyDaysBefore,
      autoInvoice,
      autoSendEmail,
      autoSendWhatsapp,
      notes,
    } = params.body;

    const trimmedTitle = typeof title === 'string' ? title.trim() : '';
    if (!trimmedTitle || trimmedTitle.length > 255) {
      return {
        status: 'VALIDATION_ERROR',
        error: 'Contract title is required and must be 255 characters or less.',
      };
    }

    const cleanClientId = typeof clientId === 'string' ? clientId.trim() : '';
    if (!cleanClientId) {
      return { status: 'VALIDATION_ERROR', error: 'Please select a client.' };
    }

    const clientBelongs = await ClientModel.existsForTenant(cleanClientId, existing.tenantId);
    if (!clientBelongs) {
      return {
        status: 'VALIDATION_ERROR',
        error: 'Selected client does not belong to this organization.',
      };
    }

    const cleanProjectId = typeof projectId === 'string' && projectId.trim() !== '' ? projectId.trim() : null;
    if (cleanProjectId) {
      const projBelongs = await ProjectModel.existsForTenant(cleanProjectId, existing.tenantId);
      if (!projBelongs) {
        return {
          status: 'VALIDATION_ERROR',
          error: 'Selected project does not belong to this organization.',
        };
      }
      if (params.user && isAssignedProjectsOnly(params.user)) {
        const assigned = await ProjectModel.isUserAssignedToProject(cleanProjectId, params.user.id);
        if (!assigned) {
          return {
            status: 'VALIDATION_ERROR',
            error: 'You can only link maintenance contracts to projects assigned to you.',
          };
        }
      }
    } else if (params.user && isAssignedProjectsOnly(params.user)) {
      return {
        status: 'VALIDATION_ERROR',
        error: 'A linked assigned project is required for your account scope.',
      };
    }

    if (!VALID_FREQUENCIES.has(frequency)) {
      return { status: 'VALIDATION_ERROR', error: 'Invalid billing cadence selected.' };
    }
    const normalizedFrequency = frequency as MaintenanceFrequency;

    const normalizedStatus = VALID_STATUSES.has(status) ? (status as MaintenanceStatus) : existing.status;

    let parsedInterval = FREQUENCY_DEFAULT_MONTHS[normalizedFrequency] ?? 1;
    if (normalizedFrequency === MaintenanceFrequency.CUSTOM) {
      const rawInt = parseInt(String(intervalMonths || ''), 10);
      if (!Number.isFinite(rawInt) || rawInt < 1 || rawInt > 120) {
        return {
          status: 'VALIDATION_ERROR',
          error: 'Custom interval months must be a whole number between 1 and 120.',
        };
      }
      parsedInterval = rawInt;
    }

    const parsedCharge = Number(chargeAmount);
    if (
      chargeAmount === undefined ||
      chargeAmount === null ||
      String(chargeAmount).trim() === '' ||
      !Number.isFinite(parsedCharge) ||
      parsedCharge < 0
    ) {
      return { status: 'VALIDATION_ERROR', error: 'Retainer amount must be a valid non-negative number.' };
    }

    const hasExplicitTaxType =
      typeof rawTaxType === 'string' && rawTaxType.trim() !== '';
    let parsedTaxType: TaxType;
    let parsedTaxRate: number;

    if (hasExplicitTaxType) {
      parsedTaxType = normalizeTaxClassification(rawTaxType);
      parsedTaxRate = getTaxRateForType(parsedTaxType);
    } else {
      parsedTaxRate =
        taxRate === undefined || taxRate === null || String(taxRate).trim() === '' ? 0 : Number(taxRate);
      if (!Number.isFinite(parsedTaxRate) || parsedTaxRate < 0 || parsedTaxRate > 100) {
        return { status: 'VALIDATION_ERROR', error: 'Tax / VAT rate must be between 0% and 100%.' };
      }
      parsedTaxType =
        parsedTaxRate === 0
          ? existing.taxType === TaxType.EXEMPT || existing.taxType === TaxType.NON_VAT
            ? existing.taxType
            : TaxType.ZERO_RATED
          : parsedTaxRate === 16
            ? TaxType.VAT_16
            : TaxType.CUSTOM;
    }

    const parsedPricingMode: TaxPricingMode =
      rawPricingMode !== undefined ? normalizePricingMode(rawPricingMode) : existing.pricingMode || TaxPricingMode.EXCLUSIVE;

    const startDt = parseDateValue(startDate);
    const nextDueDt = parseDateValue(nextDueDate);
    if (!startDt || !nextDueDt) {
      return {
        status: 'VALIDATION_ERROR',
        error: 'Enter a valid billing start date and next invoice due date.',
      };
    }

    let endDt: Date | null = null;
    if (endDate !== undefined && endDate !== null && String(endDate).trim() !== '') {
      endDt = parseDateValue(endDate);
      if (!endDt) {
        return { status: 'VALIDATION_ERROR', error: 'Enter a valid contract end date.' };
      }
      if (endDt < startDt) {
        return {
          status: 'VALIDATION_ERROR',
          error: 'Contract end date cannot be earlier than the billing start date.',
        };
      }
    }

    const parsedNotifyDays =
      notifyDaysBefore === undefined || notifyDaysBefore === null || String(notifyDaysBefore).trim() === ''
        ? existing.notifyDaysBefore
        : parseInt(String(notifyDaysBefore), 10);
    if (!Number.isFinite(parsedNotifyDays) || parsedNotifyDays < 0 || parsedNotifyDays > 365) {
      return { status: 'VALIDATION_ERROR', error: 'Invoice lead days must be between 0 and 365.' };
    }

    const willAutoInvoice = autoInvoice === 'on' || autoInvoice === true || autoInvoice === 'true';
    const willAutoEmail = autoSendEmail === 'on' || autoSendEmail === true || autoSendEmail === 'true';
    const willAutoWhatsapp = autoSendWhatsapp === 'on' || autoSendWhatsapp === true || autoSendWhatsapp === 'true';
    const cleanNotes = typeof notes === 'string' && notes.trim() !== '' ? notes.trim() : null;

    const updated = await MaintenanceModel.update(params.id, access.isSuper ? null : existing.tenantId, {
      clientId: cleanClientId,
      projectId: cleanProjectId,
      title: trimmedTitle,
      frequency: normalizedFrequency,
      intervalMonths: parsedInterval,
      status: normalizedStatus,
      chargeAmount: parsedCharge,
      taxType: parsedTaxType,
      taxRate: parsedTaxRate,
      pricingMode: parsedPricingMode,
      startDate: startDt,
      nextDueDate: nextDueDt,
      endDate: endDt,
      autoInvoice: willAutoInvoice,
      autoSendEmail: willAutoEmail,
      autoSendWhatsapp: willAutoWhatsapp,
      notifyDaysBefore: parsedNotifyDays,
      notes: cleanNotes,
    });

    if (!updated) {
      return { status: 'UPDATE_FAILED', error: 'Maintenance contract could not be updated.' };
    }

    return { status: 'OK', existing, updated };
  }

  static async toggleStatus(params: { user: any; tenantId?: string; id: string }) {
    const access = await this.verifyScheduleAccess(params);
    if (!access.schedule) {
      return {
        success: false as const,
        error: access.denied ? 'Permission denied.' : 'Contract not found.',
      };
    }

    const nextStatus =
      access.schedule.status === MaintenanceStatus.ACTIVE
        ? MaintenanceStatus.PAUSED
        : MaintenanceStatus.ACTIVE;

    await MaintenanceModel.updateStatus(params.id, access.schedule.tenantId, nextStatus);
    return {
      success: true as const,
      schedule: access.schedule,
      nextStatus,
    };
  }

  static async deleteVerifiedSchedule(id: string, tenantId: string): Promise<void> {
    await MaintenanceModel.deleteByIdAndTenant(id, tenantId);
  }

  static async deleteSchedule(params: { user: any; tenantId?: string; id: string }) {
    const access = await this.verifyScheduleAccess(params);
    if (!access.schedule) {
      return {
        success: false as const,
        error: access.denied ? 'Permission denied.' : 'Contract not found.',
      };
    }

    await MaintenanceModel.deleteByIdAndTenant(params.id, access.schedule.tenantId);
    return { success: true as const, schedule: access.schedule };
  }
}

export default MaintenanceService;
