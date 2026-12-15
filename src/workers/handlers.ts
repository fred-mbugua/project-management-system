// ══════════════════════════════════════════════════════════════════════
// Background Job Handlers
// Maps every job in the catalog (queue/jobTypes.ts) to the business logic
// that runs it on the worker. A handler that throws is retried according
// to its policy; PermanentJobError skips the retries.
// ══════════════════════════════════════════════════════════════════════

import logger from '../utils/logger';
import { JobHandlerMap } from './jobRunner';
import { PermanentJobError } from '../queue/jobTypes';
import { JobQueue } from '../queue/jobQueue';
import { emailService } from '../services/email.service';
import { ReceiptService } from '../services/receipt.service';
import { InvoiceService } from '../services/invoice.service';
import { UserNotificationService } from '../services/userNotification.service';
import { ProjectCollaborationService } from '../services/projectCollaboration.service';
import { recurringBillingService } from '../services/recurringBilling.service';
import { subscriptionBillingService } from '../services/subscriptionBilling.service';
import { EtimsService } from '../services/etims.service';
import { UserNotificationModel, PushDeviceTokenModel } from '../models/userNotification.model';
import { SmsService } from '../services/sms.service';
import { BroadcastService } from '../services/broadcast.service';
import { ExpenseService } from '../services/expense.service';

const handlerLogger = logger.child('JobHandlers');

/** Tell the team member who pressed "send" that delivery failed (they no longer wait on the request). */
async function notifyRequesterOfFailure(params: {
  userId?: string | null;
  tenantId: string;
  invoiceId: string;
  title: string;
  message: string;
  dedupeKey: string;
}): Promise<void> {
  if (!params.userId) return;
  await UserNotificationService.notifyUser(params.userId, {
    tenantId: params.tenantId,
    type: 'SYSTEM',
    title: params.title,
    body: params.message.slice(0, 500),
    url: `/invoices/${params.invoiceId}`,
    entityType: 'invoice',
    entityId: params.invoiceId,
    dedupeKey: params.dedupeKey,
  });
}

export const jobHandlers: JobHandlerMap = {
  'email.platform': async (payload) => {
    const res = await emailService.deliverPlatformEmail(payload);
    if (res.ok) return;
    if (res.transient) throw new Error(res.error || 'Transient SMTP failure');
    throw new PermanentJobError(res.error || 'Email rejected by the mail server');
  },

  'receipt.auto': async (payload) => {
    // SMS payment confirmation is independent of the email/WhatsApp receipt and has its own job.
    if (payload.trigger === 'PAYMENT_RECEIVED' && payload.paymentId) {
      await SmsService.queuePaymentReceiptSms({
        tenantId: payload.tenantId,
        invoiceId: payload.invoiceId,
        paymentId: payload.paymentId,
      }).catch((err: any) => handlerLogger.warn('Could not queue payment receipt SMS', { error: err?.message }));
    }
    const result = await ReceiptService.processAutomaticReceiptDispatch(payload);
    for (const outcome of result.outcomes) {
      if (!outcome.success) {
        handlerLogger.warn('Automatic receipt not delivered', {
          invoiceId: payload.invoiceId,
          message: outcome.message,
        });
      }
    }
  },

  'receipt.manual': async (payload, job) => {
    const outcome: any = await InvoiceService.deliverReceiptManually(payload).catch((err: any) => ({
      success: false,
      message: `The receipt could not be generated or delivered: ${err?.message || 'unexpected error'}`,
    }));
    if (!outcome.success) {
      await notifyRequesterOfFailure({
        userId: payload.requestedByUserId,
        tenantId: payload.tenantId,
        invoiceId: payload.invoiceId,
        title: `Receipt ${outcome.receiptNumber || ''} was not sent`.replace(/\s+/g, ' '),
        message: outcome.message || 'The receipt could not be delivered.',
        dedupeKey: `job-failed:${job.id}`,
      });
    }
  },

  'invoice.reminder': async (payload, job) => {
    const outcome = await InvoiceService.deliverPaymentReminder(payload).catch((err: any) => ({
      statusCode: 500,
      payload: { success: false, message: `The reminder could not be delivered: ${err?.message || 'unexpected error'}` },
    }));
    if (!outcome.payload.success) {
      await notifyRequesterOfFailure({
        userId: payload.requestedByUserId,
        tenantId: payload.tenantId,
        invoiceId: payload.invoiceId,
        title: 'Payment reminder was not sent',
        message: outcome.payload.message,
        dedupeKey: `job-failed:${job.id}`,
      });
    }
  },

  'notify.paymentReceived': async (payload) => {
    await UserNotificationService.onPaymentReceived(payload);
  },

  'notify.taskAssigned': async (payload) => {
    await UserNotificationService.onTaskAssigned(payload);
  },

  'email.projectInvite': async (payload) => {
    const res = await ProjectCollaborationService.deliverInviteEmail(payload.inviteId);
    if (res.ok) return;
    if (res.transient) throw new Error(res.error || 'Transient SMTP failure');
    throw new PermanentJobError(res.error || 'Invite email could not be delivered');
  },

  'notify.projectInvite': async (payload) => {
    await ProjectCollaborationService.notifyExistingInvitee(payload.inviteId);
  },

  'notify.projectProgress': async (payload) => {
    await UserNotificationService.onProjectProgress(payload);
  },

  'notify.clientFeedback': async (payload) => {
    await UserNotificationService.onClientFeedback(payload);
  },

  'notify.recurringInvoiceSent': async (payload) => {
    await UserNotificationService.onRecurringInvoiceSent({ ...payload, dueDate: new Date(payload.dueDate) });
  },

  'cron.recurringBilling': async () => {
    await recurringBillingService.runAutoBilling();
  },

  'cron.expensePlanAccrual': async () => {
    try {
      await ExpenseService.runPlanAccruals();
    } catch (err: any) {
      // Before the expense costing migration runs, expense_plans is absent; stay quiet until then.
      if (err?.code === '42P01') return;
      throw err;
    }
  },

  'cron.dueInvoiceReminders': async () => {
    await recurringBillingService.runDueInvoiceReminders();
  },

  'cron.subscriptionChecks': async () => {
    await subscriptionBillingService.runAllSubscriptionJobs();
  },

  'cron.etimsQueue': async () => {
    try {
      const sent = await EtimsService.runQueue();
      if (sent > 0) handlerLogger.info('eTIMS queue run', { sent });
    } catch (err: any) {
      // Before the eTIMS migration runs its columns are absent; stay quiet until then.
      if (!/column .* does not exist/i.test(String(err?.message))) throw err;
    }
  },

  'cron.deadlineReminders': async () => {
    await UserNotificationService.runDeadlineReminders();
  },

  'cron.notificationHousekeeping': async () => {
    const purged = await UserNotificationModel.purgeOld(90);
    const staleTokens = await PushDeviceTokenModel.purgeStale(270);
    handlerLogger.info('Notification housekeeping complete', { purged, staleTokens });
  },

  'sms.send': async (payload, job) => {
    const outcome = await SmsService.deliver(payload.messageId, job.attempts >= job.maxAttempts);
    // Throwing hands the job back to the queue, which retries with exponential backoff.
    if (outcome === 'retry') throw new Error('Transient SMS gateway failure; retrying');
  },

  'broadcast.start': async (payload) => {
    await BroadcastService.startJob(payload.broadcastId);
  },

  'broadcast.sendBatch': async (payload) => {
    await BroadcastService.sendBatchJob(payload.broadcastId);
  },

  'cron.smsSweep': async () => {
    const result = await SmsService.sweep();
    if (result.requeued || result.expired || result.released) handlerLogger.info('SMS sweep', result);
  },

  'cron.broadcasts': async () => {
    try {
      const result = await BroadcastService.runScheduler();
      if (result.started || result.resumed) handlerLogger.info('Broadcast scheduler', result);
    } catch (err: any) {
      // Before the broadcast migration runs its tables are absent; stay quiet until then.
      if (err?.code !== '42P01') throw err;
    }
  },

  'cron.queueHousekeeping': async () => {
    const result = await JobQueue.housekeeping();
    handlerLogger.info('Queue housekeeping complete', result);
  },
};
