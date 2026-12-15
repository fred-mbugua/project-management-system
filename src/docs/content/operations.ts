import { DocCategorySource } from '../types';
import { ui, path, steps, tip, note, warn, table, doc } from '../helpers';

const UPDATED = '2026-12-14';

export const expensesAndAccounting: DocCategorySource = {
  slug: 'expenses-and-accounting',
  title: 'Expenses & accounting',
  description: 'Record supplier payments and project costs, claim input VAT, and see cash collected, receivables, margins and your VAT position.',
  icon: 'chart-line',
  articles: [
    {
      slug: 'record-expenses',
      title: 'Record expenses and supplier payments',
      description: 'Record purchases, services, hires and asset costs, one-off or per period, track what is paid and add billable costs to quotations.',
      keywords: ['expense', 'cost', 'supplier', 'vendor', 'disbursement', 'receipt', 'etr', 'input vat', 'billable', 'overhead', 'spending', 'rental', 'hire', 'ongoing cost', 'recurring expense', 'markup', 'unpaid expense'],
      updated: '2026-12-15',
      appLink: { href: '/expenses', label: 'Open expenses' },
      related: ['expenses-and-accounting/accounting-reports-and-vat', 'projects/project-billing-and-budget', 'quotations/create-a-quotation', 'assets/add-an-asset'],
      body: `
${steps([
  `Open ${path('Expenses')} and use the ${ui('Record expense')} form.`,
  'Enter a description and choose a category, for example materials, labour, transport, equipment or subcontractor.',
  `Choose a project, or ${ui('General overhead')} for business-wide costs.`,
  `Choose the ${ui('Type of expense')}: Purchase, Service, Rental / hire, Asset usage or Other.`,
  `Choose how it is ${ui('Charged')}: one-off, or per hour, day, week, month or year.`,
  'Enter the amount and the input VAT on the supplier\'s receipt, if any.',
  'Set the payment status, add the receipt or ETR number and the vendor, and choose the client billing options.',
  `Click ${ui('Record expense')}.`,
])}

<h2>One-off and per-period costs</h2>
<p>For a one-off cost, enter the ${ui('Gross amount')} and the date incurred. For a cost charged per period, such as a generator hired per day, enter the rate, the quantity (for example 2 machines at the same rate), the VAT rate and the period from and to. The total is worked out for you.</p>

<h2>Ongoing costs</h2>
<p>For hires and subscriptions that run over time, tick ${ui('Post automatically each period')} under ${ui('Ongoing cost')}, and set a start date and, if known, an end date. One dated expense is posted for each completed period, so costs land in the right month.</p>
<p>Manage these under ${ui('Ongoing costs')} on the Expenses page: edit one, use ${ui('Stop today')} to end it, or delete it. Once costs have been posted, the rate, basis and start date are fixed, but you can still change the end date and other details.</p>

<h2>Paid and unpaid</h2>
<p>Mark an expense ${ui('Paid')} with the date paid, or ${ui('Not paid yet')} for bills you still owe. Filter the list by type and by paid or unpaid.</p>

<h2>Client billing</h2>
<ul>
  <li><strong>Billable to client</strong>: you will recharge this cost to the client.</li>
  <li><strong>Include in quotation</strong>: the cost is offered when you create a quotation for the project.</li>
  <li><strong>Markup for client (%)</strong>: added to the cost when it is quoted.</li>
</ul>
<p>The summary cards show <strong>total expenses</strong>, <strong>claimable input VAT</strong> and the number of records. Filter the list by date range, category, type and payment status.</p>
${tip('Recording input VAT here lets the Accounting page estimate your net VAT position automatically.')}
`,
    },
    {
      slug: 'accounting-reports-and-vat',
      title: 'Accounting reports and VAT estimate',
      description: 'See cash collected, total invoiced, outstanding receivables, expenses, operating margin, revenue by payment channel and an estimated VAT position.',
      keywords: ['accounting', 'reports', 'revenue', 'cash flow', 'receivables', 'profit', 'margin', 'vat return', 'output vat', 'itax', 'financial report'],
      updated: UPDATED,
      appLink: { href: '/accounting', label: 'Open accounting' },
      related: ['expenses-and-accounting/record-expenses', 'invoicing/currencies-and-tax'],
      body: `
<p>${path('Accounting')} summarises a reporting period. Choose a preset (Today, 7 Days, This Month, Last Month, Quarter, This Year, All Time) or a custom date range, then click ${ui('Filter')}.</p>

<h2>Key figures</h2>
${table(
  ['Figure', 'What it means'],
  [
    ['Cash collected', 'Payments actually received in the period.'],
    ['Total invoiced', 'The value of invoices issued in the period.'],
    ['Outstanding receivables', 'Unpaid client balances.'],
    ['Operating expenses', 'Expenses recorded in the period.'],
    ['Operating cash margin', 'Cash collected minus expenses.'],
  ]
)}

<h2>VAT estimate</h2>
<p>The VAT panel shows <strong>output VAT</strong> (charged on your invoices), <strong>input VAT</strong> (claimable from supplier expenses) and your <strong>net position</strong>. It also separates 16% VAT taxable sales, exempt supplies and non-VAT supplies.</p>
${note('This is an estimate to help you prepare. In Kenya, VAT returns are filed on iTax by the 20th of the following month. Confirm figures with your accountant before filing.')}

<h2>Revenue by channel and recent payments</h2>
<p>See how much came in through M-Pesa, bank, cash, card and other methods, and a list of recent payments with receipt references, clients and invoice numbers.</p>
`,
    },
  ],
};

export const teamAndClients: DocCategorySource = {
  slug: 'team-and-clients',
  title: 'Team & clients',
  description: 'Add team members with the right roles and permissions, limit them to specific projects, and keep a reusable client directory.',
  icon: 'users-alt',
  articles: [
    {
      slug: 'add-team-members',
      title: 'Add team members',
      description: 'Add colleagues to your workspace, choose a role, customise module permissions and limit access to assigned projects only.',
      keywords: ['add user', 'team member', 'staff', 'employee', 'invite colleague', 'seat', 'deactivate user', 'permissions', 'project scope'],
      updated: UPDATED,
      popular: true,
      appLink: { href: '/team/new', label: 'Add team member' },
      related: ['team-and-clients/roles-and-permissions', 'projects/invite-team-and-clients'],
      body: `
${steps([
  `Open ${path('Team')} and click ${ui('Add team member')}.`,
  'Enter their first and last name, work email and, optionally, phone number.',
  `Choose a ${ui('Role template / preset')}. This sets their starting permissions. See ${doc('team-and-clients/roles-and-permissions', 'Roles and permissions')}.`,
  'Optionally add an hourly rate and an M-Pesa number for payouts.',
  'Set a temporary password and share it with them privately. They can change it from their profile.',
  `Choose the ${ui('Project scope')}: ${ui('All Projects (Default)')} or ${ui('Assigned Projects Only')}.`,
  `Adjust ${ui('Module permissions')} if needed: ${ui('No access')}, ${ui('View only')} or ${ui('Full manage')} for each module.`,
  `Click ${ui('Add member')}.`,
])}

<h2>Project scope</h2>
<ul>
  <li><strong>All Projects</strong>: they can see every project, subject to their module permissions.</li>
  <li><strong>Assigned Projects Only</strong>: they only see projects they are added to or have tasks in, with those projects' invoices, quotations, documents and members.</li>
</ul>

<h2>Change or remove access</h2>
<p>Use ${ui('Edit')} to change a member's role, permissions or scope. To remove access, click ${ui('Deactivate account')}: they can no longer sign in, but their history stays. You can re-activate them later.</p>
${note('Your plan sets how many team members you can have. See your usage on the Subscription page.')}
${tip('Someone from another organisation who only needs one project? Invite them to that project instead. See <a href="/docs/projects/invite-team-and-clients">Invite your team and clients</a>.')}
`,
    },
    {
      slug: 'roles-and-permissions',
      title: 'Roles and permissions',
      description: 'What each role (owner, project manager, accountant, team member, client) can see and do by default, and how module permissions work.',
      keywords: ['roles', 'permissions', 'access control', 'owner', 'admin', 'project manager', 'accountant', 'view only', 'full manage', 'rbac', 'who can see'],
      updated: UPDATED,
      related: ['team-and-clients/add-team-members'],
      body: `
<p>Every module has three permission levels: <strong>No access</strong>, <strong>View only</strong> and <strong>Full manage</strong> (create, edit and delete). A role is a preset; you can change any module for any person.</p>

<h2>Default permissions by role</h2>
${table(
  ['Module', 'Owner', 'Project manager', 'Accountant', 'Team member'],
  [
    ['Projects', 'Manage', 'Manage', 'View', 'View'],
    ['Calendar', 'Manage', 'Manage', 'View', 'View'],
    ['Maintenance', 'Manage', 'Manage', 'View', '—'],
    ['Quotations', 'Manage', 'Manage', 'Manage', '—'],
    ['Invoices', 'Manage', 'View', 'Manage', '—'],
    ['Expenses', 'Manage', 'Manage', 'Manage', '—'],
    ['Accounting', 'Manage', '—', 'Manage', '—'],
    ['Team', 'Manage', 'Manage', '—', '—'],
    ['Clients', 'Manage', 'Manage', 'Manage', '—'],
    ['Settings', 'Manage', '—', '—', '—'],
    ['Audit log', 'Manage', '—', '—', '—'],
  ]
)}
<p>Team members start with <em>Assigned Projects Only</em> scope.</p>

<h2>Owner-only actions</h2>
<p>Some things are reserved for the workspace owner regardless of module permissions: subscription and saved cards, payment gateway credentials, e-invoicing (eTIMS) and messaging credentials.</p>

<h2>Clients</h2>
<p>Clients you invite to a project get <strong>comment-only</strong> access to that project: they can follow progress, leave notes and proposals, and pay and download invoices. See ${doc('projects/shared-projects', 'Shared projects')}.</p>
`,
    },
    {
      slug: 'manage-clients',
      title: 'Manage your client directory',
      description: 'Add clients once and reuse their details on invoices, quotations, projects and recurring contracts. Edit or deactivate clients.',
      keywords: ['client', 'customer', 'add client', 'customer list', 'contacts', 'client details', 'deactivate client', 'tax pin'],
      updated: UPDATED,
      appLink: { href: '/clients/new', label: 'Add client' },
      related: ['invoicing/create-an-invoice', 'projects/create-a-project'],
      body: `
${steps([
  `Open ${path('Clients')} and click ${ui('Add client')}.`,
  'Enter the company or client name (required), the primary contact person, email, phone, address and city.',
  'Add their tax ID if it should print on tax invoices.',
  'Add internal notes for your team. Clients never see these.',
  `Click ${ui('Save client')}.`,
])}
<p>Saved clients appear in the client picker on invoices, quotations, projects and recurring contracts. Their email and phone are used for reminders and receipts.</p>
<h2>Edit or deactivate</h2>
<p>Use ${ui('Edit')} to update details. ${ui('Deactivate client')} hides them from pickers while keeping their history. You can re-activate them at any time.</p>
${tip('In a hurry? Type a new client\'s details directly on an invoice and tick “Also save this client”.')}
`,
    },
  ],
};
