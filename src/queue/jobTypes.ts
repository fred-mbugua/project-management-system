// ══════════════════════════════════════════════════════════════════════
// Background Job Catalog
// Every job the worker can run: its payload shape, the queue it lives on
// and its retry policy. This file must not import any service, so business
// code can enqueue jobs without creating import cycles with the handlers.
// ══════════════════════════════════════════════════════════════════════

export type ReceiptChannelValue = 'EMAIL' | 'WHATSAPP' | 'BOTH';

export interface JobPayloads {
  /** Platform-level system email (subscription confirmations, reminders). */
  'email.platform': {
    to: string;
    subject: string;
    html: string;
    text?: string;
    fromName?: string;
    replyTo?: string;
    /** Unsubscribe stream (see EmailPreferencesService); missing on jobs queued before it existed. */
    stream?: 'PLATFORM_UPDATES' | 'ACCOUNT' | 'PROJECT_INVITES' | 'ORG' | 'TEST';
    /** Always sent, no unsubscribe link (maintenance notices). Billing streams are mandatory anyway. */
    mandatory?: boolean;
  };
  /** Decide and send the automatic receipt(s) after a payment / mark-as-paid. */
  'receipt.auto': {
    invoiceId: string;
    tenantId: string;
    trigger: 'PAYMENT_RECEIVED' | 'MARKED_PAID';
    paymentId?: string;
    invoiceIsNowPaid: boolean;
    overrideSend?: boolean;
    overrideChannel?: ReceiptChannelValue;
  };
  /** A receipt a team member asked to (re)send from the invoice page. */
  'receipt.manual': {
    invoiceId: string;
    tenantId: string;
    paymentId?: string;
    channel: ReceiptChannelValue;
    overrideEmail?: string;
    overridePhone?: string;
    templateOverride?: string;
    colorOverride?: string;
    requestedByUserId?: string | null;
  };
  /** A payment reminder a team member asked to send from the invoice page. */
  'invoice.reminder': {
    invoiceId: string;
    tenantId: string;
    channel: 'email' | 'whatsapp' | 'both';
    overrideEmail?: string;
    overridePhone?: string;
    requestedByUserId?: string | null;
  };
  'notify.paymentReceived': {
    tenantId: string;
    invoiceId: string;
    paymentId?: string | null;
    trigger: 'PAYMENT_RECEIVED' | 'MARKED_PAID';
  };
  'notify.taskAssigned': { taskId: string; assignedById?: string | null };
  /** Project invitation email. The link token is read from the database, never carried in the payload. */
  'email.projectInvite': { inviteId: string };
  /** In-app/push notice to an invitee who already has an account. */
  'notify.projectInvite': { inviteId: string };
  'notify.projectProgress': {
    projectId: string;
    taskId?: string | null;
    fromStatus: string | null;
    toStatus: string;
    actorId?: string | null;
  };
  'notify.clientFeedback': { projectId: string; feedbackId: string };
  'notify.recurringInvoiceSent': {
    tenantId: string;
    invoiceId: string;
    invoiceNumber: string;
    clientName: string;
    totalAmount: number;
    currency?: string | null;
    dueDate: string;
    emailSent: boolean;
    whatsappSent: boolean;
  };
  /** Deliver one SMS from the sms_messages ledger (the row is written before the job is queued). */
  'sms.send': { messageId: string };
  /** Expand a broadcast's audience into recipient rows, then fan out send batches. */
  'broadcast.start': { broadcastId: string };
  /** Send the next batch of pending recipients of a broadcast; re-queues itself until done. */
  'broadcast.sendBatch': { broadcastId: string };
  'cron.recurringBilling': Record<string, never>;
  'cron.dueInvoiceReminders': Record<string, never>;
  'cron.subscriptionChecks': Record<string, never>;
  'cron.etimsQueue': Record<string, never>;
  'cron.deadlineReminders': Record<string, never>;
  'cron.notificationHousekeeping': Record<string, never>;
  'cron.queueHousekeeping': Record<string, never>;
  'cron.smsSweep': Record<string, never>;
  'cron.broadcasts': Record<string, never>;
  'cron.expensePlanAccrual': Record<string, never>;
}

export type JobName = keyof JobPayloads;

export type QueueName = 'email' | 'messaging' | 'notifications' | 'scheduled' | 'sms' | 'broadcast';

export interface JobPolicy {
  queue: QueueName;
  /** Total tries, including the first. */
  maxAttempts: number;
  priority?: number;
}

/**
 * Retry policy per job.
 * Messaging jobs that may have already reached the client before failing
 * (receipt / reminder: email then WhatsApp) get a single attempt so a retry
 * never double-sends; SMTP transient errors are still retried inside the
 * email service. Pure transport jobs (one email, one push fan-out) retry.
 */
export const JOB_POLICIES: Record<JobName, JobPolicy> = {
  'email.platform': { queue: 'email', maxAttempts: 6, priority: 5 },
  'receipt.auto': { queue: 'messaging', maxAttempts: 1, priority: 5 },
  'receipt.manual': { queue: 'messaging', maxAttempts: 1, priority: 10 },
  'invoice.reminder': { queue: 'messaging', maxAttempts: 1, priority: 10 },
  'notify.paymentReceived': { queue: 'notifications', maxAttempts: 3, priority: 5 },
  'notify.taskAssigned': { queue: 'notifications', maxAttempts: 3, priority: 5 },
  'email.projectInvite': { queue: 'email', maxAttempts: 6, priority: 8 },
  'notify.projectInvite': { queue: 'notifications', maxAttempts: 3, priority: 8 },
  'notify.projectProgress': { queue: 'notifications', maxAttempts: 3 },
  'notify.clientFeedback': { queue: 'notifications', maxAttempts: 3, priority: 5 },
  'notify.recurringInvoiceSent': { queue: 'notifications', maxAttempts: 3 },
  'cron.recurringBilling': { queue: 'scheduled', maxAttempts: 1 },
  'cron.dueInvoiceReminders': { queue: 'scheduled', maxAttempts: 1 },
  'cron.subscriptionChecks': { queue: 'scheduled', maxAttempts: 1 },
  'cron.etimsQueue': { queue: 'scheduled', maxAttempts: 1 },
  'cron.deadlineReminders': { queue: 'scheduled', maxAttempts: 1 },
  'cron.notificationHousekeeping': { queue: 'scheduled', maxAttempts: 2 },
  'cron.queueHousekeeping': { queue: 'scheduled', maxAttempts: 2 },
  // Accrual is idempotent (one entry per plan period), so a retry is safe.
  'cron.expensePlanAccrual': { queue: 'scheduled', maxAttempts: 2 },
  // SMS: the ledger row tracks state, so a retry never re-sends a message already marked SENT.
  'sms.send': { queue: 'sms', maxAttempts: 5, priority: 5 },
  'broadcast.start': { queue: 'broadcast', maxAttempts: 3, priority: 5 },
  'broadcast.sendBatch': { queue: 'broadcast', maxAttempts: 5 },
  'cron.smsSweep': { queue: 'scheduled', maxAttempts: 1 },
  'cron.broadcasts': { queue: 'scheduled', maxAttempts: 1 },
};

export const ALL_QUEUES: QueueName[] = ['email', 'messaging', 'notifications', 'scheduled', 'sms', 'broadcast'];

/** Thrown by a handler for a failure that must not be retried (bad input, missing record). */
export class PermanentJobError extends Error {
  readonly permanent = true;
  constructor(message: string) {
    super(message);
    this.name = 'PermanentJobError';
  }
}
