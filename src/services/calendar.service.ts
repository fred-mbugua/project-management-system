// ══════════════════════════════════════════════════════════════════════
// Calendar Service - Timeline Event Aggregation, Custom Events & Metrics
// ══════════════════════════════════════════════════════════════════════

import { CalendarModel } from '../models/calendar.model';
import { ClientModel } from '../models/client.model';
import { ProjectModel } from '../models/project.model';
import { isAssignedProjectsOnly, hasModulePermission } from '../middleware/rbac';
import { buildGoogleCalendarAddUrl, buildOutlookCalendarAddUrl } from '../utils/ics';
import { formatKES } from '../utils/taxCalculator';
import appConfig from '../config/app';

export type CalendarEventCategory = 'PROJECT' | 'TASK' | 'INVOICE' | 'MAINTENANCE' | 'CUSTOM';

export interface CalendarEventItem {
  id: string;
  uid: string;
  title: string;
  shortTitle: string;
  date: Date;
  endDate: Date | null;
  allDay: boolean;
  type: CalendarEventCategory;
  categoryLabel: string;
  badgeClass: string;
  detail: string;
  description: string;
  location: string | null;
  clientName: string | null;
  projectCode: string | null;
  status: string | null;
  link: string;
  googleAddUrl: string;
  outlookAddUrl: string;
  icsDownloadUrl: string;
  isOverdue: boolean;
  canDelete: boolean;
}

export interface CalendarSummaryMetrics {
  overdueCount: number;
  todayCount: number;
  next7DaysCount: number;
  thisMonthCount: number;
}

export interface CalendarFilterFlags {
  includeProjects?: boolean;
  includeTasks?: boolean;
  includeInvoices?: boolean;
  includeMaintenance?: boolean;
  includeCustom?: boolean;
}

const VALID_CUSTOM_EVENT_TYPES = new Set(['MEETING', 'DEADLINE', 'SITE_VISIT', 'BILLING', 'REMINDER']);

function toIsoDay(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export class CalendarService {
  static async getTimelineEvents(params: {
    user: any;
    tenantId?: string | null;
    startDate?: Date | null;
    endDate?: Date | null;
    filters?: CalendarFilterFlags;
  }): Promise<CalendarEventItem[]> {
    const isSuper = params.user?.role === 'SUPER_ADMIN';
    const effectiveTenantId = params.tenantId && !isSuper ? params.tenantId : (params.tenantId || null);
    const isScoped = params.user ? isAssignedProjectsOnly(params.user) : false;
    const scopedUserId = isScoped && params.user ? params.user.id : null;

    const canSeeInvoices = hasModulePermission(params.user, 'invoices', 'view');
    const canSeeMaintenance = hasModulePermission(params.user, 'maintenance', 'view');
    const canManageCalendar = hasModulePermission(params.user, 'calendar', 'manage');

    const flags = params.filters || {};
    const wantProjects = flags.includeProjects !== false;
    const wantTasks = flags.includeTasks !== false;
    const wantInvoices = flags.includeInvoices !== false && canSeeInvoices;
    const wantMaintenance = flags.includeMaintenance !== false && canSeeMaintenance;
    const wantCustom = flags.includeCustom !== false;

    const scope = {
      tenantId: isSuper && !params.tenantId ? null : effectiveTenantId,
      scopedUserId,
      startDate: params.startDate || null,
      endDate: params.endDate || null,
    };

    const [projects, tasks, invoices, maint, customEvents] = await Promise.all([
      wantProjects ? CalendarModel.findUpcomingProjectMilestones(scope) : Promise.resolve([]),
      wantTasks ? CalendarModel.findUpcomingTasks(scope) : Promise.resolve([]),
      wantInvoices ? CalendarModel.findUpcomingDueInvoices(scope) : Promise.resolve([]),
      wantMaintenance ? CalendarModel.findUpcomingMaintenance(scope) : Promise.resolve([]),
      wantCustom ? CalendarModel.findCustomEvents(scope) : Promise.resolve([]),
    ]);

    const baseUrl = (process.env.APP_URL || appConfig.appUrl || 'http://localhost:3000').replace(/\/$/, '');
    const todayIso = toIsoDay(new Date());

    const items: CalendarEventItem[] = [];

    for (const r of projects) {
      const dt = new Date(r.event_date);
      if (isNaN(dt.getTime())) continue;
      const title = `Project Milestone: ${r.title}`;
      const detail = [r.project_code ? `[${r.project_code}]` : '', r.client_name ? `Client: ${r.client_name}` : '', `Status: ${r.status}`]
        .filter(Boolean)
        .join(' · ');
      const link = `/projects/${r.id}`;
      const fullUrl = `${baseUrl}${link}`;
      const description = `${detail}\nView in workspace: ${fullUrl}`;

      items.push({
        id: r.id,
        uid: `project-${r.id}@pmerp`,
        title,
        shortTitle: r.title,
        date: dt,
        endDate: null,
        allDay: true,
        type: 'PROJECT',
        categoryLabel: 'Project',
        badgeClass: 'badge-primary',
        detail,
        description,
        location: null,
        clientName: r.client_name || null,
        projectCode: r.project_code || null,
        status: r.status || null,
        link,
        googleAddUrl: buildGoogleCalendarAddUrl({ title, description, start: dt, allDay: true }),
        outlookAddUrl: buildOutlookCalendarAddUrl({ title, description, start: dt, allDay: true }),
        icsDownloadUrl: `/calendar/events/PROJECT/${encodeURIComponent(r.id)}/export.ics`,
        isOverdue: toIsoDay(dt) < todayIso,
        canDelete: false,
      });
    }

    for (const r of tasks) {
      const dt = new Date(r.event_date);
      if (isNaN(dt.getTime())) continue;
      const title = `Task Due: ${r.title}`;
      const detail = [r.project_code ? `[${r.project_code}]` : '', `Priority: ${r.priority}`, r.status ? `Status: ${r.status}` : '']
        .filter(Boolean)
        .join(' · ');
      const link = r.project_id ? `/projects/${r.project_id}` : '/projects';
      const fullUrl = `${baseUrl}${link}`;
      const description = `${detail}\nView in workspace: ${fullUrl}`;

      items.push({
        id: r.id,
        uid: `task-${r.id}@pmerp`,
        title,
        shortTitle: r.title,
        date: dt,
        endDate: null,
        allDay: true,
        type: 'TASK',
        categoryLabel: 'Task',
        badgeClass: 'badge-warning',
        detail,
        description,
        location: null,
        clientName: null,
        projectCode: r.project_code || null,
        status: r.status || null,
        link,
        googleAddUrl: buildGoogleCalendarAddUrl({ title, description, start: dt, allDay: true }),
        outlookAddUrl: buildOutlookCalendarAddUrl({ title, description, start: dt, allDay: true }),
        icsDownloadUrl: `/calendar/events/TASK/${encodeURIComponent(r.id)}/export.ics`,
        isOverdue: toIsoDay(dt) < todayIso,
        canDelete: false,
      });
    }

    for (const r of invoices) {
      const dt = new Date(r.event_date);
      if (isNaN(dt.getTime())) continue;
      const bal = parseFloat(String(r.balance_due ?? r.total_amount ?? 0)) || 0;
      const title = `Invoice Due: ${r.title}`;
      const detail = `Client: ${r.client_name} · Balance: ${formatKES(bal)}`;
      const link = `/invoices/${r.id}`;
      const fullUrl = `${baseUrl}${link}`;
      const description = `${detail}\nView invoice: ${fullUrl}`;

      items.push({
        id: r.id,
        uid: `invoice-${r.id}@pmerp`,
        title,
        shortTitle: `${r.title} (${r.client_name})`,
        date: dt,
        endDate: null,
        allDay: true,
        type: 'INVOICE',
        categoryLabel: 'Invoice',
        badgeClass: 'badge-danger',
        detail,
        description,
        location: null,
        clientName: r.client_name || null,
        projectCode: null,
        status: r.status || null,
        link,
        googleAddUrl: buildGoogleCalendarAddUrl({ title, description, start: dt, allDay: true }),
        outlookAddUrl: buildOutlookCalendarAddUrl({ title, description, start: dt, allDay: true }),
        icsDownloadUrl: `/calendar/events/INVOICE/${encodeURIComponent(r.id)}/export.ics`,
        isOverdue: toIsoDay(dt) < todayIso,
        canDelete: false,
      });
    }

    for (const r of maint) {
      const dt = new Date(r.event_date);
      if (isNaN(dt.getTime())) continue;
      const title = `Maintenance Renewal: ${r.title}`;
      const charge = parseFloat(String(r.charge_amount || 0)) || 0;
      const detail = `Client: ${r.client_name} · ${r.frequency}${charge > 0 ? ` · ${formatKES(charge)}` : ''}`;
      const link = `/maintenance/${r.id}/edit`;
      const fullUrl = `${baseUrl}${link}`;
      const description = `${detail}\nManage contract: ${fullUrl}`;

      items.push({
        id: r.id,
        uid: `maintenance-${r.id}@pmerp`,
        title,
        shortTitle: r.title,
        date: dt,
        endDate: null,
        allDay: true,
        type: 'MAINTENANCE',
        categoryLabel: 'Maintenance',
        badgeClass: 'badge-info',
        detail,
        description,
        location: null,
        clientName: r.client_name || null,
        projectCode: null,
        status: 'ACTIVE',
        link,
        googleAddUrl: buildGoogleCalendarAddUrl({ title, description, start: dt, allDay: true }),
        outlookAddUrl: buildOutlookCalendarAddUrl({ title, description, start: dt, allDay: true }),
        icsDownloadUrl: `/calendar/events/MAINTENANCE/${encodeURIComponent(r.id)}/export.ics`,
        isOverdue: toIsoDay(dt) < todayIso,
        canDelete: false,
      });
    }

    for (const ev of customEvents) {
      const dt = new Date(ev.startAt);
      if (isNaN(dt.getTime())) continue;
      const detailParts = [
        ev.eventType ? ev.eventType.replace(/_/g, ' ') : 'Event',
        ev.clientName ? `Client: ${ev.clientName}` : '',
        ev.projectCode ? `[${ev.projectCode}]` : '',
        ev.location ? ev.location : '',
      ].filter(Boolean);
      const detail = detailParts.join(' · ');
      const description = [ev.description || '', detail].filter(Boolean).join('\n');
      const link = ev.projectId ? `/projects/${ev.projectId}` : '/calendar';

      items.push({
        id: ev.id,
        uid: `custom-${ev.id}@pmerp`,
        title: ev.title,
        shortTitle: ev.title,
        date: dt,
        endDate: ev.endAt,
        allDay: ev.allDay,
        type: 'CUSTOM',
        categoryLabel: 'Event',
        badgeClass: 'badge-subtle',
        detail: detail || 'Workspace Event',
        description: description || ev.title,
        location: ev.location,
        clientName: ev.clientName || null,
        projectCode: ev.projectCode || null,
        status: ev.eventType,
        link,
        googleAddUrl: buildGoogleCalendarAddUrl({
          title: ev.title,
          description,
          location: ev.location || undefined,
          start: dt,
          end: ev.endAt,
          allDay: ev.allDay,
        }),
        outlookAddUrl: buildOutlookCalendarAddUrl({
          title: ev.title,
          description,
          location: ev.location || undefined,
          start: dt,
          end: ev.endAt,
          allDay: ev.allDay,
        }),
        icsDownloadUrl: `/calendar/events/CUSTOM/${encodeURIComponent(ev.id)}/export.ics`,
        isOverdue: false,
        canDelete: canManageCalendar,
      });
    }

    return items.sort((a, b) => a.date.getTime() - b.date.getTime());
  }

  static computeSummaryMetrics(events: CalendarEventItem[], referenceDate: Date = new Date()): CalendarSummaryMetrics {
    const todayIso = toIsoDay(referenceDate);
    const in7Days = new Date(referenceDate.getFullYear(), referenceDate.getMonth(), referenceDate.getDate() + 7);
    const in7Iso = toIsoDay(in7Days);
    const monthPrefix = `${referenceDate.getFullYear()}-${String(referenceDate.getMonth() + 1).padStart(2, '0')}`;

    let overdueCount = 0;
    let todayCount = 0;
    let next7DaysCount = 0;
    let thisMonthCount = 0;

    for (const ev of events) {
      const iso = toIsoDay(ev.date);
      if (ev.isOverdue) overdueCount++;
      if (iso === todayIso) todayCount++;
      if (iso >= todayIso && iso <= in7Iso) next7DaysCount++;
      if (iso.startsWith(monthPrefix)) thisMonthCount++;
    }

    return { overdueCount, todayCount, next7DaysCount, thisMonthCount };
  }

  static async getFormLookups(user: any, tenantId?: string) {
    const isScoped = user ? isAssignedProjectsOnly(user) : false;
    const scopedUserId = isScoped && user ? user.id : null;
    const [clients, projects] = await Promise.all([
      ClientModel.findActiveForSelect(tenantId || null),
      ProjectModel.findActiveForSelect(tenantId || null, scopedUserId),
    ]);
    return { clients, projects };
  }

  static async createCustomEvent(params: {
    tenantId: string;
    userId: string;
    body: Record<string, any>;
  }): Promise<{ success: boolean; error?: string; event?: any }> {
    const title = String(params.body.title || '').trim();
    const startDateRaw = String(params.body.startDate || '').trim();
    const startTimeRaw = String(params.body.startTime || '').trim();
    const endTimeRaw = String(params.body.endTime || '').trim();
    const allDay = params.body.allDay === true || params.body.allDay === 'true' || params.body.allDay === 'on' || !startTimeRaw;
    const rawType = String(params.body.eventType || 'MEETING').trim().toUpperCase();
    const eventType = VALID_CUSTOM_EVENT_TYPES.has(rawType) ? rawType : 'MEETING';

    if (!title || title.length > 255) {
      return { success: false, error: 'Event title is required (max 255 characters).' };
    }
    if (!startDateRaw || !/^\d{4}-\d{2}-\d{2}$/.test(startDateRaw)) {
      return { success: false, error: 'A valid start date (YYYY-MM-DD) is required.' };
    }

    const startAt = allDay
      ? new Date(`${startDateRaw}T09:00:00.000Z`)
      : new Date(`${startDateRaw}T${startTimeRaw.slice(0, 5)}:00`);
    if (isNaN(startAt.getTime())) {
      return { success: false, error: 'Invalid start date or time.' };
    }

    let endAt: Date | null = null;
    if (!allDay && endTimeRaw) {
      const candidate = new Date(`${startDateRaw}T${endTimeRaw.slice(0, 5)}:00`);
      if (!isNaN(candidate.getTime()) && candidate.getTime() > startAt.getTime()) {
        endAt = candidate;
      }
    }

    const clientId = typeof params.body.clientId === 'string' && params.body.clientId.trim() ? params.body.clientId.trim() : null;
    const projectId = typeof params.body.projectId === 'string' && params.body.projectId.trim() ? params.body.projectId.trim() : null;

    if (clientId) {
      const belongs = await ClientModel.existsForTenant(clientId, params.tenantId);
      if (!belongs) return { success: false, error: 'Selected client does not belong to this organization.' };
    }
    if (projectId) {
      const belongs = await ProjectModel.existsForTenant(projectId, params.tenantId);
      if (!belongs) return { success: false, error: 'Selected project does not belong to this organization.' };
    }

    const created = await CalendarModel.createCustomEvent({
      tenantId: params.tenantId,
      createdByUserId: params.userId,
      projectId,
      clientId,
      title,
      description: typeof params.body.description === 'string' ? params.body.description.slice(0, 2000) : null,
      eventType,
      location: typeof params.body.location === 'string' ? params.body.location.slice(0, 255) : null,
      startAt,
      endAt,
      allDay,
    });

    return { success: true, event: created };
  }

  static async deleteCustomEvent(id: string, tenantId: string): Promise<boolean> {
    return CalendarModel.deleteCustomEvent(id, tenantId);
  }
}

export default CalendarService;
