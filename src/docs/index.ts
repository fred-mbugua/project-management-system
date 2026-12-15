// ══════════════════════════════════════════════════════════════════════
// Help Centre content registry. Category order here is the order shown
// on /docs and in the documentation sidebar.
// ══════════════════════════════════════════════════════════════════════

import { DocCategorySource } from './types';
import { gettingStarted } from './content/gettingStarted';
import { invoicing } from './content/invoicing';
import { quotations, payments } from './content/quotationsAndPayments';
import { projects, calendar, recurringBilling } from './content/projects';
import { expensesAndAccounting, teamAndClients } from './content/operations';
import { messaging, account, troubleshooting } from './content/messagingAndAccount';

export const DOC_CATEGORIES: DocCategorySource[] = [
  gettingStarted,
  invoicing,
  quotations,
  payments,
  projects,
  calendar,
  recurringBilling,
  expensesAndAccounting,
  teamAndClients,
  messaging,
  account,
  troubleshooting,
];

/**
 * In-app page → most relevant help page. Checked in order; the first prefix that
 * matches the current path wins. Used for the "Guide for this page" sidebar link.
 */
export const CONTEXTUAL_HELP: Array<{ prefix: string; ref: string }> = [
  { prefix: '/dashboard', ref: 'getting-started/dashboard-tour' },
  { prefix: '/invoices/new', ref: 'invoicing/create-an-invoice' },
  { prefix: '/invoices', ref: 'invoicing' },
  { prefix: '/quotations', ref: 'quotations' },
  { prefix: '/expenses', ref: 'expenses-and-accounting/record-expenses' },
  { prefix: '/accounting', ref: 'expenses-and-accounting/accounting-reports-and-vat' },
  { prefix: '/projects/new', ref: 'projects/create-a-project' },
  { prefix: '/projects', ref: 'projects' },
  { prefix: '/calendar', ref: 'calendar' },
  { prefix: '/maintenance', ref: 'recurring-billing' },
  { prefix: '/team', ref: 'team-and-clients/add-team-members' },
  { prefix: '/clients', ref: 'team-and-clients/manage-clients' },
  { prefix: '/settings/sms', ref: 'messaging/sms' },
  { prefix: '/settings', ref: 'getting-started/set-up-your-company-profile' },
  { prefix: '/subscription', ref: 'account/subscription-and-plans' },
  { prefix: '/audit-logs', ref: 'account/audit-log' },
  { prefix: '/notifications', ref: 'messaging/notifications-and-push' },
  { prefix: '/profile', ref: 'account/profile-and-security' },
  { prefix: '/workspace', ref: 'projects/shared-projects' },
];
