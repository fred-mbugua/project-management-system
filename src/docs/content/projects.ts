import { DocCategorySource } from '../types';
import { ui, path, steps, tip, note, warn, table, doc } from '../helpers';

const UPDATED = '2026-12-14';

export const projects: DocCategorySource = {
  slug: 'projects',
  title: 'Projects & Gantt charts',
  description: 'Plan projects, track tasks and milestones on a Gantt chart, attach documents, follow budgets and bring your team and clients in.',
  icon: 'folder',
  articles: [
    {
      slug: 'create-a-project',
      title: 'Create a project',
      description: 'Create a project with a code, client, budget, dates and scope, and invite your team and client while you set it up.',
      keywords: ['new project', 'start project', 'project code', 'budget', 'project status', 'planning', 'scope'],
      updated: UPDATED,
      popular: true,
      appLink: { href: '/projects/new', label: 'New project' },
      related: ['projects/tasks-and-milestones', 'projects/invite-team-and-clients', 'projects/project-billing-and-budget'],
      body: `
${steps([
  `Open ${path('Projects')} and click ${ui('New project')}.`,
  `Enter a ${ui('Project name')} and a short ${ui('Project code')} (for example <code>WEB-024</code>). The code appears on linked invoices and quotations.`,
  `Choose the ${ui('Associated client')}, or ${ui('Internal / no client')} for internal work.`,
  `Enter a ${ui('Total budget')} if you want to track how much has been invoiced against it.`,
  `Set the ${ui('Initial status')} (Planning, In progress or On hold), the start date and the target end date.`,
  `Describe the ${ui('Scope &amp; description')}.`,
  `Optionally, under ${ui('Invite people')}, add team members' emails and their project role, and tick the box to invite the client.`,
  `Click ${ui('Create project')}.`,
])}

<h2>The project page</h2>
<p>A project opens with summary cards for <strong>budget</strong> (and how much is invoiced), <strong>task progress</strong>, <strong>invoiced</strong> amounts and the <strong>assigned team</strong>. The tabs below hold everything else:</p>
${table(
  ['Tab', 'Use it to'],
  [
    ['Overview', 'See progress, deadlines and recent activity.'],
    ['Tasks', 'Add, filter and update tasks and milestones.'],
    ['Gantt chart', 'Plan and reschedule on a timeline.'],
    ['Billing', 'See and create linked invoices, quotations and expenses.'],
    ['Documents', 'Upload and preview contracts, specs and deliverables.'],
    ['Assets', 'See and add the equipment used on the project. See <a href="/docs/assets/asset-register">Project assets</a>.'],
    ['Team', 'Assign members from your workspace.'],
    ['Access &amp; invites', 'Invite people by email and see invitation history.'],
    ['Client feedback', 'Read client notes and change proposals.'],
  ]
)}

<h2>Statuses</h2>
<p>Projects can be <strong>Planning</strong>, <strong>In progress</strong>, <strong>On hold</strong>, <strong>Completed</strong> or <strong>Cancelled</strong>. Change the status with ${ui('Edit')}.</p>
${note('Your plan sets how many active projects you can have. You can see your usage in <a href="/docs/account/subscription-and-plans">Subscription</a>.')}
`,
    },
    {
      slug: 'tasks-and-milestones',
      title: 'Tasks, milestones and dependencies',
      description: 'Add tasks with assignees, priorities, dates, estimates and dependencies, then track progress from To do to Completed.',
      keywords: ['task', 'add task', 'milestone', 'deliverable', 'assign', 'priority', 'dependency', 'predecessor', 'due date', 'progress', 'blocked', 'hours'],
      updated: UPDATED,
      popular: true,
      related: ['projects/gantt-chart', 'calendar/using-the-calendar', 'messaging/notifications-and-push'],
      body: `
<h2>Add a task</h2>
${steps([
  `Open the project and click ${ui('New task')} or ${ui('Add task')}.`,
  `Enter a ${ui('Task title')}.`,
  `Choose who to ${ui('Assign to')}, and a ${ui('Priority')}: Low, Medium, High or Urgent.`,
  `Set a ${ui('Start date')} and a ${ui('Due date &amp; time')}.`,
  `Optionally pick a task it ${ui('Depends on (predecessor)')}, enter ${ui('Est. hours')} and add details.`,
  `Click ${ui('Add task')}.`,
])}

<h2>Task statuses</h2>
${table(
  ['Status', 'Meaning'],
  [
    ['To do', 'Not started.'],
    ['In progress', 'Being worked on.'],
    ['In review', 'Done and waiting for review or sign-off.'],
    ['Completed', 'Finished. Counts towards project progress.'],
    ['Blocked', 'Waiting on something else.'],
  ]
)}
<p>Change a status from the task list, or open the task with ${ui('Edit')} to update status, progress (%), actual hours, dates and assignee.</p>

<h2>Filter tasks</h2>
<p>Use the filters above the list: ${ui('All')}, ${ui('Active')}, ${ui('Completed')} and ${ui('Overdue')}.</p>

<h2>Dependencies</h2>
<p>A dependency means one task should start after another finishes. On the Gantt chart, dependencies are drawn as arrows, and a warning appears when a task is scheduled to start before its predecessor ends.</p>
${tip('Assigned people get reminders before task deadlines. Turn these on or off per person in <a href="/docs/messaging/notifications-and-push">notification settings</a>.')}
`,
    },
    {
      slug: 'gantt-chart',
      title: 'Plan with the Gantt chart',
      description: 'Drag tasks to reschedule, resize to change duration, zoom from days to quarters, filter by status or assignee, and export to PDF, Excel or Microsoft Project.',
      keywords: ['gantt', 'timeline', 'schedule', 'drag', 'reschedule', 'zoom', 'export gantt', 'microsoft project', 'xlsx', 'pdf', 'png', 'critical path'],
      updated: UPDATED,
      popular: true,
      related: ['projects/tasks-and-milestones', 'calendar/using-the-calendar'],
      body: `
<p>Open a project and choose the ${ui('Gantt chart')} tab. Each task is a bar from its start date to its due date. Click ${ui('Full view')} for more room.</p>

<h2>Reschedule tasks</h2>
<ul>
  <li><strong>Drag a bar</strong> left or right to move the task.</li>
  <li><strong>Drag either edge</strong> to change its start or due date.</li>
  <li><strong>Click a bar</strong> to open and edit the task.</li>
</ul>
<p>Changes save as you make them. People with view-only access can click bars to see details, but cannot move them.</p>

<h2>Navigate the timeline</h2>
<ul>
  <li>Zoom with ${ui('Day')}, ${ui('Week')}, ${ui('Month')} or ${ui('Quarter')}.</li>
  <li>${ui('Today')} jumps to the current date; ${ui('Fit')} fits the whole project on screen.</li>
  <li>${ui('Links')} shows or hides dependency arrows.</li>
  <li>Filter by status (all, active only, completed, overdue, blocked) or by assignee.</li>
</ul>
<p>Chips above the chart flag overdue tasks and <strong>dependency conflicts</strong> (a task that starts before its predecessor finishes).</p>

<h2>Export the chart</h2>
<p>Click ${ui('Download')} and pick a format:</p>
${table(
  ['Group', 'Formats'],
  [
    ['Visual', 'PDF (auto paper size, landscape), PDF A3 for large prints, PDF single page, PNG (high resolution), JPEG, SVG'],
    ['Data', 'Excel (.xlsx), CSV, JSON'],
    ['Scheduling tools', 'Microsoft Project (.xml), which also opens in ProjectLibre and GanttProject'],
  ]
)}
<p>Tick ${ui('Use current zoom &amp; filters')} to export exactly what you see.</p>
`,
    },
    {
      slug: 'project-billing-and-budget',
      title: 'Project billing, budget and expenses',
      description: 'Link invoices, quotations and expenses to a project to see how much of the budget is invoiced, paid and spent.',
      keywords: ['project budget', 'project invoice', 'budget tracking', 'invoiced percentage', 'project expenses', 'profitability', 'billing tab'],
      updated: UPDATED,
      related: ['invoicing/create-an-invoice', 'expenses-and-accounting/record-expenses'],
      body: `
<p>The ${ui('Billing')} tab of a project collects every invoice, quotation and expense linked to it. Use ${ui('New invoice')} or ${ui('New quote')} on the tab to create one that is already linked.</p>
<ul>
  <li><strong>Budget card</strong>: the project budget and the percentage already invoiced. If no budget is set, use ${ui('Edit')} to add one.</li>
  <li><strong>Invoiced card</strong>: how many invoices, how many are unpaid, or <em>Fully paid</em>.</li>
  <li><strong>Invoices, Quotations, Expenses</strong>: lists with totals, statuses and quick actions.</li>
</ul>
${tip('To link an expense, choose the project when you record it. See <a href="/docs/expenses-and-accounting/record-expenses">Record expenses</a>.')}
`,
    },
    {
      slug: 'project-documents',
      title: 'Upload and share project documents',
      description: 'Attach contracts, drawings, specifications and deliverables to a project, preview them in the browser and share them with clients.',
      keywords: ['upload', 'documents', 'files', 'attachments', 'contract', 'blueprint', 'preview', 'download file', 'storage'],
      updated: UPDATED,
      related: ['projects/invite-team-and-clients', 'account/subscription-and-plans'],
      body: `
${steps([
  `Open the project, choose the ${ui('Documents')} tab and click ${ui('Upload')}.`,
  'Optionally enter a document title.',
  'Choose a file: PDF, Word, Excel, CSV, images, TXT or ZIP, up to 15 MB.',
  `Click ${ui('Upload document')}.`,
])}
<p>Click ${ui('Preview')} to view a document in the browser (zoom, fit, copy, open in a new tab), or ${ui('Download')} to save it. Clients and invited members see the project's documents in their shared project view.</p>
${note('Uploaded files count towards your plan\'s storage. Usage is shown in Settings and Subscription.')}
`,
    },
    {
      slug: 'invite-team-and-clients',
      title: 'Invite your team and clients to a project',
      description: 'Invite anyone by email, including people outside your organisation, as a team member or a comment-only client, and manage invitations.',
      keywords: ['invite', 'share project', 'collaborate', 'client access', 'external', 'guest', 'invitation', 'resend invite', 'revoke', 'project role', 'team leader'],
      updated: UPDATED,
      popular: true,
      related: ['projects/shared-projects', 'projects/client-feedback-and-proposals', 'team-and-clients/add-team-members'],
      body: `
<p>There are two ways to give someone access to a project:</p>
<ul>
  <li><strong>Assign</strong> a member of your workspace from the ${ui('Team')} tab.</li>
  <li><strong>Invite by email</strong> from ${ui('Access &amp; invites')}. Anyone can be invited, including people from other organisations.</li>
</ul>

<h2>Assign a workspace member</h2>
${steps([
  `On the ${ui('Team')} tab, click ${ui('Assign')}.`,
  'Select the user and a project role: Team Leader, Lead Engineer or Contributor.',
  `Click ${ui('Assign to project')}.`,
])}

<h2>Invite people by email</h2>
${steps([
  `On ${ui('Access &amp; invites')}, click ${ui('Invite by email')} (or ${ui('Invite client')}).`,
  'Enter up to 20 email addresses, separated by commas or new lines.',
  `Choose ${ui('Invite as')}: <strong>Team member</strong> (works on the project) or <strong>Client</strong> (comment-only).`,
  'Pick a project role and add an optional personal message.',
  `Click ${ui('Send invitation')}. To send the link yourself, tick ${ui('Don\'t email it')} and copy the link from the invitation history.`,
])}

${table(
  ['Access', 'They can'],
  [
    ['Team member', 'See and work on the project\'s tasks. People from other organisations see it under Shared projects.'],
    ['Client', 'Follow progress, leave notes and change proposals, pay invoices and download documents. They cannot change tasks or billing.'],
  ]
)}

<h2>Manage invitations</h2>
<p>${ui('Invitation history')} shows every invite with its status: pending, accepted, declined, revoked or expired. Use ${ui('Copy link')}, ${ui('Resend')} or ${ui('Revoke')} on any pending invite. The ${ui('Participation log')} records invites, joins, removals and client activity.</p>
`,
    },
    {
      slug: 'client-feedback-and-proposals',
      title: 'Client notes and change proposals',
      description: 'Clients can leave notes on milestones and propose changes. Review them, reply, and accept or decline proposals from the project page.',
      keywords: ['client feedback', 'change request', 'proposal', 'client comment', 'notes', 'approve change', 'scope change'],
      updated: UPDATED,
      related: ['projects/invite-team-and-clients', 'projects/shared-projects'],
      body: `
<p>Clients invited to a project can leave a note on any milestone, or submit a <strong>change proposal</strong> for one milestone or the whole project.</p>
${steps([
  `Open the project and choose ${ui('Client feedback')}. New items are marked ${ui('New')}.`,
  'Read the note or proposal.',
  `For a proposal, click ${ui('Accept')} or ${ui('Decline')} and add a reply. The client sees your reply in their shared project view.`,
  `Click ${ui('Mark all as read')} when you are done.`,
])}
${note('Only workspace admins and project managers can see client notes and proposals.')}
`,
    },
    {
      slug: 'shared-projects',
      title: 'Shared projects: working on someone else\'s project',
      description: 'How invited team members and clients accept invitations, follow milestones, pay invoices, leave notes and download documents.',
      keywords: ['shared projects', 'accept invitation', 'guest account', 'client view', 'invited', 'external collaborator', 'workspace'],
      updated: UPDATED,
      appLink: { href: '/workspace', label: 'Open shared projects' },
      related: ['projects/invite-team-and-clients', 'projects/client-feedback-and-proposals'],
      body: `
<p>${path('Shared projects')} lists projects other organisations have invited you to, and projects you follow as a client.</p>

<h2>Accept an invitation</h2>
${steps([
  'Open the link in the invitation email, or find the invitation under <strong>Pending invitations</strong> on Shared projects.',
  'If you do not have an account yet, create one from the invitation page. It only takes a name and password.',
  `Click ${ui('Accept')}. To refuse, click ${ui('Decline')}.`,
])}

<h2>Inside a shared project</h2>
${table(
  ['Section', 'What you can do'],
  [
    ['Milestones', 'See progress and due dates. Update the status of tasks assigned to you, and add notes to milestones.'],
    ['Invoices &amp; payments', 'See invoices, balances and statuses; pay online and download invoices and receipts.'],
    ['Notes &amp; proposals', 'Leave a note for the team or propose a change. You can see when the team has read it and their reply.'],
    ['Documents', 'Download files the team has shared.'],
    ['Team', 'See who is on the project.'],
  ]
)}
`,
    },
  ],
};

export const calendar: DocCategorySource = {
  slug: 'calendar',
  title: 'Calendar',
  description: 'See deadlines, due invoices and renewals in one calendar, schedule events, and sync with Google Calendar, Apple Calendar or Outlook.',
  icon: 'calendar-alt',
  articles: [
    {
      slug: 'using-the-calendar',
      title: 'Use the operations calendar',
      description: 'View project milestones, task deadlines, due invoices, maintenance renewals and your own events by month, week, year or agenda.',
      keywords: ['calendar', 'schedule', 'events', 'meeting', 'site visit', 'deadline', 'agenda', 'due today', 'new event'],
      updated: UPDATED,
      appLink: { href: '/calendar', label: 'Open calendar' },
      related: ['calendar/sync-google-calendar', 'calendar/subscribe-ical-feed'],
      body: `
<p>${path('Calendar')} brings together everything with a date: project milestones, task deadlines, invoice due dates, maintenance renewals and your own events.</p>

<h2>Find your way around</h2>
<ul>
  <li>Counters at the top show items that are <strong>Overdue</strong>, <strong>Due today</strong>, in the <strong>Next 7 days</strong> and <strong>This month</strong>.</li>
  <li>Switch views with ${ui('Month')}, ${ui('Week')}, ${ui('Year')} or ${ui('Agenda')}, and use ${ui('Today')} to come back to the present.</li>
  <li>Filter by ${ui('Projects')}, ${ui('Tasks')}, ${ui('Invoices')}, ${ui('Maintenance')} or ${ui('Events')}.</li>
  <li>Click a date to list everything on that day; click an item to see details and ${ui('Open record')}.</li>
</ul>

<h2>Schedule an event</h2>
${steps([
  `Click ${ui('New event')}.`,
  `Enter a title and choose a type: Meeting, Site visit, Deadline, Billing review or Reminder.`,
  'Set the date and start and end times, or tick All-day event.',
  'Optionally link a client and project, and add a location or meeting link and notes.',
  `Click ${ui('Save event')}.`,
])}

<h2>Add one item to another calendar</h2>
<p>Open any item and use ${ui('Add to External Calendar')}: Google Calendar, Outlook web, or an <code>.ics</code> file for Apple Calendar and desktop Outlook. ${ui('Export .ics')} at the top downloads everything at once.</p>
`,
    },
    {
      slug: 'sync-google-calendar',
      title: 'Sync with Google Calendar',
      description: 'Connect your Google account to push project milestones, task deadlines, invoice due dates and maintenance renewals into Google Calendar.',
      keywords: ['google calendar', 'sync', 'gmail calendar', 'connect google', 'calendar integration', 'oauth'],
      updated: UPDATED,
      appLink: { href: '/calendar', label: 'Open calendar' },
      related: ['calendar/subscribe-ical-feed', 'calendar/using-the-calendar'],
      body: `
${steps([
  `Open ${path('Calendar')} and click ${ui('Connect calendars')}.`,
  `Under ${ui('Google Calendar direct sync')}, click ${ui('Connect Google Calendar')}.`,
  'Sign in with Google and allow calendar access.',
  `Back in the app, click ${ui('Sync now')}. Your items appear in Google Calendar.`,
])}
<p>The panel shows the connected account and when it last synced. Click ${ui('Sync now')} after big changes, or ${ui('Disconnect')} to stop syncing.</p>
${note('Google Calendar sync is per user, so each person connects their own account.')}
`,
    },
    {
      slug: 'subscribe-ical-feed',
      title: 'Subscribe from Apple Calendar, Outlook or Thunderbird (iCal)',
      description: 'Use your private iCal feed so Apple Calendar, Microsoft Outlook, Google Calendar or Thunderbird stay up to date automatically.',
      keywords: ['ical', 'ics', 'apple calendar', 'outlook', 'thunderbird', 'nextcloud', 'subscribe', 'calendar feed', 'webcal', 'iphone calendar'],
      updated: UPDATED,
      appLink: { href: '/calendar', label: 'Open calendar' },
      related: ['calendar/sync-google-calendar'],
      body: `
${steps([
  `Open ${path('Calendar', 'Connect calendars')}.`,
  `Under ${ui('Universal iCalendar feed (.ics)')}, choose what to include: project milestones, task deadlines, due invoices, maintenance renewals and custom events.`,
  `Use ${ui('Apple / desktop calendar')}, ${ui('Subscribe in Google')} or ${ui('Subscribe in Outlook')}, or ${ui('Copy')} the private URL and add it as a subscribed calendar in any app.`,
])}
<p>Your calendar app refreshes the feed on its own schedule, usually every few hours.</p>
${warn('Anyone with the feed URL can see your calendar. If it has been shared by mistake, click <span class="doc-ui">Regenerate URL</span>: the old link stops working immediately.')}
`,
    },
  ],
};

export const recurringBilling: DocCategorySource = {
  slug: 'recurring-billing',
  title: 'Recurring billing & retainers',
  description: 'Bill maintenance contracts, retainers and SLAs automatically every week, month, quarter or year, with payment links sent for you.',
  icon: 'sync',
  articles: [
    {
      slug: 'recurring-contracts',
      title: 'Set up a recurring contract (retainer or SLA)',
      description: 'Schedule automatic invoices for retainers and maintenance contracts, catch up on past billing periods, and send payment links automatically.',
      keywords: ['recurring invoice', 'retainer', 'maintenance', 'sla', 'subscription billing', 'monthly invoice', 'auto invoice', 'mrr', 'contract', 'billing cadence'],
      updated: UPDATED,
      popular: true,
      appLink: { href: '/maintenance', label: 'Open maintenance' },
      related: ['recurring-billing/manage-recurring-contracts', 'invoicing/payment-reminders'],
      body: `
<p>A recurring contract creates an invoice for the same client and amount on a schedule. Find it under ${path('Maintenance')}.</p>

<h2>Create a contract</h2>
${steps([
  `Open ${path('Maintenance')} and use ${ui('Schedule recurring contract')}.`,
  'Enter a contract or retainer title, choose the client and, optionally, a linked project.',
  `Choose the ${ui('Billing cadence')}: weekly, bi-weekly, monthly, quarterly, biannually, annually, or a custom number of months.`,
  'Enter the retainer amount per invoice.',
  `Set the ${ui('Billing start date')} and ${ui('Next invoice due date')}. Add a contract end date if it has one.`,
  `Describe the ${ui('SLA scope / deliverables')}. This becomes the invoice description.`,
  'Choose whether to email the invoice PDF and payment link, and whether to send a WhatsApp reminder, when each invoice is generated or due.',
  `Check the ${ui('Projected Billing Schedule')}, then click ${ui('Schedule contract')}.`,
])}

<h2>Contracts that started in the past</h2>
<p>If the start date is in the past, the form shows how many billing intervals have already passed and their total. Tick ${ui('Generate and dispatch all accrued invoices upon saving')} to create those invoices straight away.</p>

<h2>When invoices are created</h2>
<p>Due contracts are invoiced automatically shortly after midnight each day. You can also click ${ui('Run billing now')} to process all due contracts immediately, or ${ui('Invoice now')} on one contract.</p>
`,
    },
    {
      slug: 'manage-recurring-contracts',
      title: 'Edit, pause and review recurring contracts',
      description: 'Change a contract, pause or resume billing, see every invoice it generated and customise those invoices.',
      keywords: ['edit contract', 'pause billing', 'resume', 'cancel retainer', 'contract invoices', 'customize recurring invoice'],
      updated: UPDATED,
      appLink: { href: '/maintenance', label: 'Open maintenance' },
      related: ['recurring-billing/recurring-contracts'],
      body: `
<h2>The contract list</h2>
<p>The top of ${path('Maintenance')} shows <strong>active retainers</strong>, <strong>monthly recurring revenue (MRR)</strong> and the total number of contracts. The table lists each contract's client, cadence, amount, next due date, invoices and status. Filter by date or status (Active, Paused, Completed, Cancelled).</p>

<h2>Change a contract</h2>
<p>Click ${ui('Edit')} to change the amount, cadence, dates, scope or messaging options. Changes apply to invoices generated from then on.</p>

<h2>Pause or resume</h2>
<p>Use the status toggle on the contract. A <strong>Paused</strong> contract keeps its history but stops generating invoices until you resume it.</p>

<h2>See and customise generated invoices</h2>
<p>Open a contract's invoices to see each one's number, due date, period, total and status. Use ${ui('Customize invoice')} to change the template, brand colour, due date, title, notes or payment terms, or ${ui('Open full invoice')} for everything else.</p>
`,
    },
  ],
};
