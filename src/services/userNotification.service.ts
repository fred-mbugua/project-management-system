// ══════════════════════════════════════════════════════════════════════
// User Notification Service
// Single entry point for in-app + push notifications:
//  - event triggers (payment received, recurring invoice sent, task assigned)
//  - scheduled reminders (task deadlines, project deadlines)
//  - per-user preferences: master switch, push switch, per-type channels,
//    quiet hours and temporary snooze
// ══════════════════════════════════════════════════════════════════════

import logger from '../utils/logger';
import { formatCurrency } from '../utils/currencies';
import { resolveUserPermissions, hasModulePermission } from '../middleware/rbac';
import { UserRole } from '../models/types';
import {
  UserNotificationModel,
  NotificationPreferenceModel,
  NotificationPreferencesRow,
  NotificationLookupModel,
  PushDeviceTokenModel,
  TypeChannelSetting,
} from '../models/userNotification.model';
import { PushService } from './push.service';
import { ProjectParticipantModel, ProjectWorkspaceModel, ProjectFeedbackModel } from '../models/projectCollaboration.model';

const notifLogger = logger.child('UserNotifications');

// ──────────────────────────────────────────────
// Catalog of notification types (drives the preferences UI too)
// ──────────────────────────────────────────────

export type NotificationType =
  | 'PAYMENT_RECEIVED'
  | 'RECURRING_INVOICE_SENT'
  | 'TASK_ASSIGNED'
  | 'TASK_DUE_REMINDER'
  | 'PROJECT_DEADLINE_REMINDER'
  | 'PROJECT_INVITE'
  | 'PROJECT_PROGRESS'
  | 'CLIENT_INVOICE'
  | 'CLIENT_FEEDBACK'
  | 'SYSTEM';

export interface NotificationTypeInfo {
  type: NotificationType;
  label: string;
  description: string;
  icon: string;
  audience: string;
  defaults: TypeChannelSetting;
  configurable: boolean;
}

export const NOTIFICATION_TYPES: NotificationTypeInfo[] = [
  {
    type: 'PAYMENT_RECEIVED',
    label: 'Payments received',
    description: 'An invoice payment is recorded: M-Pesa, card, bank transfer or a manual entry.',
    icon: 'uil-money-bill',
    audience: 'People who can view invoices',
    defaults: { inApp: true, push: true },
    configurable: true,
  },
  {
    type: 'RECURRING_INVOICE_SENT',
    label: 'Recurring invoices sent',
    description: 'A recurring maintenance invoice is generated and sent to the client.',
    icon: 'uil-repeat',
    audience: 'People who can view invoices',
    defaults: { inApp: true, push: true },
    configurable: true,
  },
  {
    type: 'TASK_ASSIGNED',
    label: 'Tasks assigned to me',
    description: 'Someone assigns a project task to you.',
    icon: 'uil-clipboard-notes',
    audience: 'The task assignee',
    defaults: { inApp: true, push: true },
    configurable: true,
  },
  {
    type: 'TASK_DUE_REMINDER',
    label: 'Task deadline reminders',
    description: 'One day before a task you own is due, and daily for up to 3 days once it is overdue.',
    icon: 'uil-clock',
    audience: 'The task assignee',
    defaults: { inApp: true, push: true },
    configurable: true,
  },
  {
    type: 'PROJECT_DEADLINE_REMINDER',
    label: 'Project deadline reminders',
    description: '7 days and 1 day before a project ends, and daily for up to 3 days once overdue.',
    icon: 'uil-calendar-alt',
    audience: 'Tenant owners and project members',
    defaults: { inApp: true, push: true },
    configurable: true,
  },
  {
    type: 'PROJECT_INVITE',
    label: 'Project invitations',
    description: 'Someone invites you to a project, or someone accepts an invitation you sent.',
    icon: 'uil-envelope-add',
    audience: 'The invitee and the person who invited them',
    defaults: { inApp: true, push: true },
    configurable: true,
  },
  {
    type: 'PROJECT_PROGRESS',
    label: 'Project progress (clients)',
    description: 'A milestone changes status or the project moves to a new stage, on a project you follow as a client.',
    icon: 'uil-chart-growth',
    audience: 'Clients following the project',
    defaults: { inApp: true, push: true },
    configurable: true,
  },
  {
    type: 'CLIENT_INVOICE',
    label: 'Invoices & payments (clients)',
    description: 'A new invoice is issued for your project, an invoice is due or overdue, or your payment is received.',
    icon: 'uil-invoice',
    audience: 'Clients following the project',
    defaults: { inApp: true, push: true },
    configurable: true,
  },
  {
    type: 'CLIENT_FEEDBACK',
    label: 'Client notes & change proposals',
    description: 'A client leaves a note, a milestone note or proposes a change on a project.',
    icon: 'uil-comment-alt-message',
    audience: 'Tenant owners and project managers',
    defaults: { inApp: true, push: true },
    configurable: true,
  },
  {
    type: 'SYSTEM',
    label: 'Account & test messages',
    description: 'Test notifications and important account notices.',
    icon: 'uil-bell',
    audience: 'You',
    defaults: { inApp: true, push: true },
    configurable: false,
  },
];

const TYPE_MAP = new Map(NOTIFICATION_TYPES.map((t) => [t.type, t]));

export function resolveTypeSetting(prefs: NotificationPreferencesRow, type: string): TypeChannelSetting {
  const info = TYPE_MAP.get(type as NotificationType);
  const defaults = info?.defaults || { inApp: true, push: true };
  if (info && !info.configurable) return defaults;
  const saved = prefs.typeSettings?.[type] || {};
  return {
    inApp: typeof saved.inApp === 'boolean' ? saved.inApp : defaults.inApp,
    push: typeof saved.push === 'boolean' ? saved.push : defaults.push,
  };
}

// ──────────────────────────────────────────────
// Quiet hours helpers
// ──────────────────────────────────────────────

const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

export function isValidTimezone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

function minutesOfDayInZone(date: Date, timezone: string): number {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: isValidTimezone(timezone) ? timezone : 'Africa/Nairobi',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  const h = parseInt(parts.find((p) => p.type === 'hour')?.value || '0', 10);
  const m = parseInt(parts.find((p) => p.type === 'minute')?.value || '0', 10);
  return h * 60 + m;
}

function toMinutes(hhmm: string): number {
  const match = TIME_RE.exec(hhmm);
  if (!match) return 0;
  return parseInt(match[1], 10) * 60 + parseInt(match[2], 10);
}

export function isWithinQuietHours(prefs: NotificationPreferencesRow, now: Date = new Date()): boolean {
  if (!prefs.quietHoursEnabled) return false;
  const start = toMinutes(prefs.quietHoursStart);
  const end = toMinutes(prefs.quietHoursEnd);
  if (start === end) return false;
  const current = minutesOfDayInZone(now, prefs.timezone);
  // Window may wrap past midnight (e.g. 22:00 → 07:00)
  return start < end ? current >= start && current < end : current >= start || current < end;
}

export function isSnoozed(prefs: NotificationPreferencesRow, now: Date = new Date()): boolean {
  return !!prefs.mutedUntil && prefs.mutedUntil.getTime() > now.getTime();
}

// ──────────────────────────────────────────────
// Core dispatch
// ──────────────────────────────────────────────

export interface NotifyInput {
  tenantId: string | null;
  type: NotificationType;
  title: string;
  body: string;
  url?: string | null;
  entityType?: string | null;
  entityId?: string | null;
  /** Unique per user; a second notify with the same key is a no-op. */
  dedupeKey?: string | null;
}

export interface NotifyOutcome {
  userId: string;
  stored: boolean;
  pushed: boolean;
  reason?: string;
}

function dateLabel(value: any): string {
  const d = new Date(value);
  if (isNaN(d.getTime())) return '';
  return d.toLocaleDateString('en-KE', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
}

function dayKey(date: Date = new Date()): string {
  return date.toISOString().slice(0, 10);
}

export class UserNotificationService {
  private static sweepRunning = false;

  /** Notify one user, honouring their preferences. Never throws. */
  static async notifyUser(userId: string, input: NotifyInput): Promise<NotifyOutcome> {
    try {
      const prefs = await NotificationPreferenceModel.findByUser(userId);
      if (!prefs.notificationsEnabled && input.type !== 'SYSTEM') {
        return { userId, stored: false, pushed: false, reason: 'disabled' };
      }
      const channel = resolveTypeSetting(prefs, input.type);
      if (!channel.inApp && !channel.push) {
        return { userId, stored: false, pushed: false, reason: 'type-disabled' };
      }

      // The inbox row is also the dedupe record, so it is written even when only push
      // is wanted; such rows are flagged in_app = false and stay out of the inbox.
      const created = await UserNotificationModel.create({
        tenantId: input.tenantId,
        userId,
        type: input.type,
        title: input.title,
        body: input.body,
        url: input.url || null,
        entityType: input.entityType || null,
        entityId: input.entityId || null,
        dedupeKey: input.dedupeKey || null,
        inApp: channel.inApp,
      });
      if (!created) return { userId, stored: false, pushed: false, reason: 'duplicate' };

      const pushAllowed =
        channel.push &&
        prefs.pushEnabled &&
        (input.type === 'SYSTEM' || (!isSnoozed(prefs) && !isWithinQuietHours(prefs)));

      if (!pushAllowed) {
        await UserNotificationModel.setPushStatus(created.id, 'SKIPPED');
        return { userId, stored: channel.inApp, pushed: false, reason: 'push-suppressed' };
      }

      const result = await PushService.sendToUser(userId, {
        notificationId: created.id,
        type: input.type,
        title: input.title,
        body: input.body,
        url: input.url || '/notifications',
        tag: input.dedupeKey || `${input.type}:${input.entityId || created.id}`,
      });
      const status = result.attempted === 0 ? 'NO_DEVICE' : result.delivered > 0 ? 'SENT' : 'FAILED';
      await UserNotificationModel.setPushStatus(created.id, status);
      return { userId, stored: channel.inApp, pushed: result.delivered > 0 };
    } catch (err: any) {
      notifLogger.error('notifyUser failed', { userId, type: input.type, error: err?.message });
      return { userId, stored: false, pushed: false, reason: 'error' };
    }
  }

  static async notifyUsers(userIds: string[], input: NotifyInput): Promise<NotifyOutcome[]> {
    const unique = Array.from(new Set(userIds.filter(Boolean)));
    const outcomes: NotifyOutcome[] = [];
    for (const id of unique) {
      outcomes.push(await this.notifyUser(id, input));
    }
    return outcomes;
  }

  /** Active tenant users whose permissions include viewing invoices. */
  private static async invoiceAudience(tenantId: string): Promise<string[]> {
    const users = await NotificationLookupModel.findActiveTenantUsers(tenantId);
    return users
      .filter((u) => {
        const perms = resolveUserPermissions(u.role as UserRole, u.permissions);
        return perms?.invoices && perms.invoices !== 'none';
      })
      .map((u) => u.id);
  }

  private static async tenantOwnerIds(tenantId: string): Promise<string[]> {
    const users = await NotificationLookupModel.findActiveTenantUsers(tenantId);
    return users.filter((u) => u.role === UserRole.TENANT_OWNER).map((u) => u.id);
  }

  // ──────────────────────────────────────────────
  // Event triggers (fire-and-forget from business code)
  // ──────────────────────────────────────────────

  static async onPaymentReceived(params: {
    tenantId: string;
    invoiceId: string;
    paymentId?: string | null;
    trigger: 'PAYMENT_RECEIVED' | 'MARKED_PAID';
  }): Promise<void> {
    try {
      const invoice = await NotificationLookupModel.findInvoiceSummary(params.invoiceId);
      if (!invoice) return;
      const payment = params.paymentId ? await NotificationLookupModel.findPaymentSummary(params.paymentId) : null;

      const amount = payment ? payment.amount : invoice.total_amount;
      const amountText = formatCurrency(amount, invoice.currency);
      const client = invoice.client_name || 'A client';
      const fullyPaid = invoice.status === 'PAID';
      const method = payment?.payment_method ? ` via ${String(payment.payment_method).replace(/_/g, ' ')}` : '';

      const title =
        params.trigger === 'MARKED_PAID'
          ? `Invoice ${invoice.invoice_number} marked as paid`
          : `Payment received: ${amountText}`;
      const body =
        params.trigger === 'MARKED_PAID'
          ? `${client}'s invoice ${invoice.invoice_number} (${formatCurrency(invoice.total_amount, invoice.currency)}) is now fully paid.`
          : `${client} paid ${amountText}${method} on ${invoice.invoice_number}. ` +
            (fullyPaid
              ? 'The invoice is now fully paid.'
              : `Balance due: ${formatCurrency(invoice.balance_due, invoice.currency)}.`);

      const recipients = await this.invoiceAudience(params.tenantId);
      await this.notifyUsers(recipients, {
        tenantId: params.tenantId,
        type: 'PAYMENT_RECEIVED',
        title,
        body,
        url: `/invoices/${invoice.id}`,
        entityType: 'invoice',
        entityId: invoice.id,
        dedupeKey: params.paymentId ? `payment:${params.paymentId}` : `invoice-paid:${invoice.id}`,
      });

      if (invoice.project_id) {
        const clientIds = await ProjectParticipantModel.findClientUserIds(invoice.project_id);
        await this.notifyUsers(clientIds, {
          tenantId: params.tenantId,
          type: 'CLIENT_INVOICE',
          title: fullyPaid ? `Invoice ${invoice.invoice_number} paid in full` : `Payment received: ${amountText}`,
          body: fullyPaid
            ? `Thank you. Invoice ${invoice.invoice_number} is fully paid. Your receipt is ready to download.`
            : `We received ${amountText} on invoice ${invoice.invoice_number}. Balance due: ${formatCurrency(invoice.balance_due, invoice.currency)}.`,
          url: `/workspace/projects/${invoice.project_id}#billing`,
          entityType: 'invoice',
          entityId: invoice.id,
          dedupeKey: params.paymentId ? `client-payment:${params.paymentId}` : `client-invoice-paid:${invoice.id}`,
        });
      }
    } catch (err: any) {
      notifLogger.warn('Payment notification failed', { invoiceId: params.invoiceId, error: err?.message });
    }
  }

  static async onRecurringInvoiceSent(params: {
    tenantId: string;
    invoiceId: string;
    invoiceNumber: string;
    clientName: string;
    totalAmount: number;
    currency?: string | null;
    dueDate: Date;
    emailSent: boolean;
    whatsappSent: boolean;
  }): Promise<void> {
    try {
      const channels = [params.emailSent ? 'email' : '', params.whatsappSent ? 'WhatsApp' : '']
        .filter(Boolean)
        .join(' and ');
      const delivery = channels ? `Sent to the client by ${channels}.` : 'Generated, but not delivered to the client automatically; send it manually.';
      const recipients = await this.invoiceAudience(params.tenantId);
      await this.notifyUsers(recipients, {
        tenantId: params.tenantId,
        type: 'RECURRING_INVOICE_SENT',
        title: `Recurring invoice ${params.invoiceNumber} issued`,
        body: `${params.clientName || 'Client'}: ${formatCurrency(params.totalAmount, params.currency)}, due ${dateLabel(params.dueDate)}. ${delivery}`,
        url: `/invoices/${params.invoiceId}`,
        entityType: 'invoice',
        entityId: params.invoiceId,
        dedupeKey: `recurring-invoice:${params.invoiceId}`,
      });

      const invoice = await NotificationLookupModel.findInvoiceSummary(params.invoiceId);
      if (invoice?.project_id) {
        const clientIds = await ProjectParticipantModel.findClientUserIds(invoice.project_id);
        await this.notifyUsers(clientIds, {
          tenantId: params.tenantId,
          type: 'CLIENT_INVOICE',
          title: `New invoice ${params.invoiceNumber}`,
          body: `${formatCurrency(params.totalAmount, params.currency)} due ${dateLabel(params.dueDate)}. Open the project to pay or download it.`,
          url: `/workspace/projects/${invoice.project_id}#billing`,
          entityType: 'invoice',
          entityId: params.invoiceId,
          dedupeKey: `client-new-invoice:${params.invoiceId}`,
        });
      }
    } catch (err: any) {
      notifLogger.warn('Recurring invoice notification failed', { invoiceId: params.invoiceId, error: err?.message });
    }
  }

  static async onTaskAssigned(params: { taskId: string; assignedById?: string | null }): Promise<void> {
    try {
      const task = await NotificationLookupModel.findTaskSummary(params.taskId);
      if (!task || !task.assigned_to_id) return;
      if (params.assignedById && params.assignedById === task.assigned_to_id) return; // self-assignment
      const due = task.due_date ? ` Due ${dateLabel(task.due_date)}.` : '';
      await this.notifyUser(task.assigned_to_id, {
        tenantId: task.tenant_id,
        type: 'TASK_ASSIGNED',
        title: `New task: ${task.title}`,
        body: `You were assigned a ${String(task.priority || 'MEDIUM').toLowerCase()} priority task in ${task.project_name}.${due}`,
        url: `/projects/${task.project_id}`,
        entityType: 'task',
        entityId: task.id,
        // One per assignment; re-assigning back later notifies again on a new day.
        dedupeKey: `task-assigned:${task.id}:${task.assigned_to_id}:${dayKey()}`,
      });
    } catch (err: any) {
      notifLogger.warn('Task assignment notification failed', { taskId: params.taskId, error: err?.message });
    }
  }

  /**
   * Tell the project's clients that work moved forward: a milestone changed status,
   * or the project itself moved to a new stage. Progress-percentage nudges are not sent.
   */
  static async onProjectProgress(params: {
    projectId: string;
    taskId?: string | null;
    fromStatus: string | null;
    toStatus: string;
    actorId?: string | null;
  }): Promise<void> {
    try {
      if (params.fromStatus === params.toStatus) return;
      const project = await ProjectWorkspaceModel.findProjectWithTenant(params.projectId);
      if (!project) return;
      const clientIds = (await ProjectParticipantModel.findClientUserIds(params.projectId)).filter(
        (id) => id !== params.actorId
      );
      if (clientIds.length === 0) return;

      const label = (s: string) => String(s || '').replace(/_/g, ' ').toLowerCase();
      let title: string;
      let body: string;
      let entityType = 'project';
      let entityId = project.id;

      if (params.taskId) {
        const task = await ProjectWorkspaceModel.findTask(params.taskId, params.projectId);
        if (!task) return;
        entityType = 'task';
        entityId = task.id;
        if (params.toStatus === 'COMPLETED') {
          title = `Milestone completed: ${task.title}`;
          body = `${task.title} on ${project.name} is complete.`;
        } else {
          title = `Milestone update: ${task.title}`;
          body = `${task.title} on ${project.name} moved to ${label(params.toStatus)}.`;
        }
      } else {
        title = `${project.name} is now ${label(params.toStatus)}`;
        body = `The project moved from ${label(params.fromStatus || 'new')} to ${label(params.toStatus)}.`;
      }

      await this.notifyUsers(clientIds, {
        tenantId: project.tenant_id,
        type: 'PROJECT_PROGRESS',
        title,
        body,
        url: `/workspace/projects/${project.id}`,
        entityType,
        entityId,
        dedupeKey: `progress:${entityId}:${params.toStatus}:${dayKey()}`,
      });
    } catch (err: any) {
      notifLogger.warn('Project progress notification failed', { projectId: params.projectId, error: err?.message });
    }
  }

  /** Alert the people who manage a project that a client left a note or proposed a change. */
  static async onClientFeedback(params: { projectId: string; feedbackId: string }): Promise<void> {
    try {
      const project = await ProjectWorkspaceModel.findProjectWithTenant(params.projectId);
      const feedback = await ProjectFeedbackModel.findForProject(params.feedbackId, params.projectId);
      if (!project || !feedback) return;

      const tenantUsers = await NotificationLookupModel.findActiveTenantUsers(project.tenant_id);
      const memberIds = new Set(await NotificationLookupModel.findActiveProjectMemberIds(project.id));
      const recipients = tenantUsers
        .filter((u) => {
          if (u.role === UserRole.TENANT_OWNER) return true;
          const user = { role: u.role, permissions: resolveUserPermissions(u.role as UserRole, u.permissions) } as any;
          return hasModulePermission(user, 'projects', 'manage') && memberIds.has(u.id);
        })
        .map((u) => u.id);

      const isProposal = feedback.kind === 'CHANGE_REQUEST';
      const snippet = String(feedback.title || feedback.body || '').slice(0, 140);
      await this.notifyUsers(recipients, {
        tenantId: project.tenant_id,
        type: 'CLIENT_FEEDBACK',
        title: isProposal ? `Change proposed on ${project.name}` : `Client note on ${project.name}`,
        body: snippet,
        url: `/projects/${project.id}#client`,
        entityType: 'project_feedback',
        entityId: feedback.id,
        dedupeKey: `client-feedback:${feedback.id}`,
      });
    } catch (err: any) {
      notifLogger.warn('Client feedback notification failed', { projectId: params.projectId, error: err?.message });
    }
  }

  // ──────────────────────────────────────────────
  // Scheduled reminders
  // ──────────────────────────────────────────────

  static async runDeadlineReminders(): Promise<{ taskReminders: number; projectReminders: number }> {
    if (this.sweepRunning) return { taskReminders: 0, projectReminders: 0 };
    this.sweepRunning = true;
    let taskReminders = 0;
    let projectReminders = 0;
    const now = new Date();

    try {
      // Tasks: due within the next 24h, or overdue (up to 3 days)
      const tasks = await NotificationLookupModel.findTasksNeedingReminder(24, 3);
      for (const t of tasks) {
        const due = new Date(t.due_date);
        const dueIso = due.toISOString();
        const overdue = due.getTime() < now.getTime();
        const input: NotifyInput = overdue
          ? {
              tenantId: t.tenant_id,
              type: 'TASK_DUE_REMINDER',
              title: `Overdue task: ${t.title}`,
              body: `This task in ${t.project_name} was due ${dateLabel(due)}. Update its status or due date.`,
              url: `/projects/${t.project_id}`,
              entityType: 'task',
              entityId: t.id,
              dedupeKey: `task-overdue:${t.id}:${dueIso}:${dayKey(now)}`,
            }
          : {
              tenantId: t.tenant_id,
              type: 'TASK_DUE_REMINDER',
              title: `Task due soon: ${t.title}`,
              body: `Due ${dateLabel(due)} in ${t.project_name}.`,
              url: `/projects/${t.project_id}`,
              entityType: 'task',
              entityId: t.id,
              dedupeKey: `task-due-soon:${t.id}:${dueIso}`,
            };
        const out = await this.notifyUser(t.assigned_to_id, input);
        if (out.stored || out.pushed) taskReminders++;
      }

      // Projects: 7 days out, 1 day out, and overdue (up to 3 days)
      const projects = await NotificationLookupModel.findProjectsNeedingReminder(7, 3);
      for (const p of projects) {
        const end = new Date(p.end_date);
        const endIso = end.toISOString();
        const msLeft = end.getTime() - now.getTime();
        let stage: string;
        let title: string;
        let body: string;
        if (msLeft < 0) {
          stage = `overdue:${dayKey(now)}`;
          title = `Project past deadline: ${p.name}`;
          body = `${p.name} (${p.code}) was due ${dateLabel(end)} and is still ${String(p.status).replace(/_/g, ' ').toLowerCase()}.`;
        } else if (msLeft <= 24 * 3600 * 1000) {
          stage = '1d';
          title = `Project due tomorrow: ${p.name}`;
          body = `${p.name} (${p.code}) is due ${dateLabel(end)}.`;
        } else {
          stage = '7d';
          const days = Math.ceil(msLeft / (24 * 3600 * 1000));
          title = `Project due in ${days} days: ${p.name}`;
          body = `${p.name} (${p.code}) is due ${dateLabel(end)}.`;
        }

        const recipients = [
          ...(await this.tenantOwnerIds(p.tenant_id)),
          ...(await NotificationLookupModel.findActiveProjectMemberIds(p.id)),
        ];
        const outcomes = await this.notifyUsers(recipients, {
          tenantId: p.tenant_id,
          type: 'PROJECT_DEADLINE_REMINDER',
          title,
          body,
          url: `/projects/${p.id}`,
          entityType: 'project',
          entityId: p.id,
          dedupeKey: `project-deadline:${p.id}:${endIso}:${stage}`,
        });
        projectReminders += outcomes.filter((o) => o.stored || o.pushed).length;
      }

      // Clients: project invoices due within 3 days, then daily while overdue (up to 7 days)
      const dueInvoices = await NotificationLookupModel.findClientInvoiceDueReminders(3, 7);
      for (const inv of dueInvoices) {
        const due = new Date(inv.due_date);
        const overdue = due.getTime() < now.getTime();
        const balance = formatCurrency(inv.balance_due ?? inv.total_amount, inv.currency);
        const outcome = await this.notifyUser(inv.user_id, {
          tenantId: inv.tenant_id,
          type: 'CLIENT_INVOICE',
          title: overdue ? `Invoice ${inv.invoice_number} is overdue` : `Invoice ${inv.invoice_number} is due ${dateLabel(due)}`,
          body: `${balance} outstanding on ${inv.project_name} (${inv.tenant_name}). Pay securely from the project workspace.`,
          url: `/workspace/projects/${inv.project_id}#billing`,
          entityType: 'invoice',
          entityId: inv.invoice_id,
          // At most one reminder per invoice per day
          dedupeKey: `client-invoice-due:${inv.invoice_id}:${dayKey(now)}`,
        });
        if (outcome.stored || outcome.pushed) projectReminders++;
      }
    } catch (err: any) {
      notifLogger.error('Deadline reminder sweep failed', { error: err?.message });
    } finally {
      this.sweepRunning = false;
    }

    if (taskReminders || projectReminders) {
      notifLogger.info('Deadline reminders sent', { taskReminders, projectReminders });
    }
    return { taskReminders, projectReminders };
  }

  // Scheduling lives in the background worker (src/workers/scheduler.ts): deadline reminders
  // hourly at :15, housekeeping daily at 03:40.

  // ──────────────────────────────────────────────
  // Preferences
  // ──────────────────────────────────────────────

  static async getPreferences(userId: string): Promise<NotificationPreferencesRow> {
    return NotificationPreferenceModel.findByUser(userId);
  }

  static async updatePreferences(userId: string, body: any): Promise<NotificationPreferencesRow> {
    const current = await NotificationPreferenceModel.findByUser(userId);
    const next: NotificationPreferencesRow = { ...current, typeSettings: { ...current.typeSettings } };

    if (typeof body.notificationsEnabled === 'boolean') next.notificationsEnabled = body.notificationsEnabled;
    if (typeof body.pushEnabled === 'boolean') next.pushEnabled = body.pushEnabled;
    if (typeof body.quietHoursEnabled === 'boolean') next.quietHoursEnabled = body.quietHoursEnabled;
    if (typeof body.quietHoursStart === 'string' && TIME_RE.test(body.quietHoursStart)) {
      next.quietHoursStart = body.quietHoursStart;
    }
    if (typeof body.quietHoursEnd === 'string' && TIME_RE.test(body.quietHoursEnd)) {
      next.quietHoursEnd = body.quietHoursEnd;
    }
    if (typeof body.timezone === 'string' && body.timezone.length <= 64 && isValidTimezone(body.timezone)) {
      next.timezone = body.timezone;
    }

    // Snooze: number of hours (1-168), or 0/null to clear.
    if (body.snoozeHours !== undefined) {
      const hours = Number(body.snoozeHours);
      next.mutedUntil =
        Number.isFinite(hours) && hours > 0 ? new Date(Date.now() + Math.min(hours, 168) * 3600 * 1000) : null;
    }

    if (body.typeSettings && typeof body.typeSettings === 'object') {
      for (const info of NOTIFICATION_TYPES) {
        if (!info.configurable) continue;
        const incoming = body.typeSettings[info.type];
        if (!incoming || typeof incoming !== 'object') continue;
        const merged = { ...resolveTypeSetting(current, info.type) };
        if (typeof incoming.inApp === 'boolean') merged.inApp = incoming.inApp;
        if (typeof incoming.push === 'boolean') merged.push = incoming.push;
        next.typeSettings[info.type] = merged;
      }
    }

    return NotificationPreferenceModel.upsert(next);
  }
}

export default UserNotificationService;
