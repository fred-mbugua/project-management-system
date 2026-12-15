import { DocCategorySource } from '../types';
import { ui, path, steps, tip, note, warn, table, doc } from '../helpers';

const UPDATED = '2026-12-14';

export const gettingStarted: DocCategorySource = {
  slug: 'getting-started',
  title: 'Getting started',
  description: 'Create your workspace, find your way around the dashboard and set up your company profile before you send your first invoice.',
  icon: 'rocket',
  articles: [
    {
      slug: 'create-your-workspace',
      title: 'Create your workspace and choose a plan',
      description: 'Sign up with email or Google, choose between a 30-day plan trial and pay-per-document billing, and pick KES or USD pricing.',
      keywords: ['sign up', 'register', 'create account', 'trial', 'google sign in', 'free trial', 'onboarding', 'new account'],
      updated: UPDATED,
      popular: true,
      appLink: { href: '/auth/register', label: 'Create a workspace' },
      related: ['getting-started/quick-start-checklist', 'account/subscription-and-plans', 'account/pay-per-document'],
      body: `
<p>Your <strong>workspace</strong> is your organisation's private space: its clients, invoices, quotations, projects and team. Each workspace is kept separate from every other business on the platform.</p>

<h2>Choose how you want to pay</h2>
<p>There are two ways to use the platform. You can switch between them later from ${path('Subscription')}.</p>
${table(
  ['Option', 'Best for', 'What you get'],
  [
    ['<strong>Monthly plan</strong> (30-day trial)', 'Teams that run projects and bill clients every month', 'Projects and Gantt charts, invoices, quotations, recurring contracts, expenses, accounting, team members and the client payment portal. Limits depend on the plan.'],
    ['<strong>Pay-per-document</strong>', 'Occasional invoices or quotations', 'No monthly fee. Draft invoices and quotations for free, then pay a small fee by M-Pesa to unlock each PDF.'],
  ]
)}

<h2>Sign up with Google</h2>
${steps([
  `Open the <a href="/auth/register">registration page</a>.`,
  `Choose ${ui('Continue with Google — Full Trial')} for a plan trial, or ${ui('Continue with Google — Pay-Per-Doc')} for pay-per-document billing.`,
  'Pick your Google account. Your workspace is created and you land on the dashboard.',
])}

<h2>Sign up with email</h2>
${steps([
  `On the <a href="/auth/register">registration page</a>, choose your pricing currency: ${ui('KES (Kenya)')} or ${ui('USD (Global)')}.`,
  `Under ${ui('Organization &amp; admin account')}, enter your company name, your name, work email and (optionally) phone number.`,
  'Choose a password of at least 8 characters. Twelve or more is recommended.',
  `Under ${ui('Plan selection')}, pick a plan or ${ui('Pay-per-document')}.`,
  'Submit the form. You are signed in as the <strong>workspace owner</strong>.',
])}
${note('The person who creates the workspace becomes its owner. Owners can manage billing, settings, payment gateways and every module. You can add other people later with their own roles.')}

<h2>Signing in later</h2>
<p>Go to <a href="/auth/login">Sign in</a> and use the same email and password, or the same Google account. If you installed the app on your phone or computer, open it from your home screen or app list.</p>

<h2>What to do next</h2>
<p>Follow the ${doc('getting-started/quick-start-checklist', 'quick-start checklist')} to add your logo, payment details and first client in about ten minutes.</p>
`,
    },
    {
      slug: 'quick-start-checklist',
      title: 'Quick-start checklist: your first 10 minutes',
      description: 'A short checklist to get your workspace ready: company profile, logo, payment options, first client, first invoice and team.',
      keywords: ['checklist', 'setup', 'first steps', 'how to start', 'onboarding guide', 'beginner'],
      updated: UPDATED,
      popular: true,
      related: ['getting-started/set-up-your-company-profile', 'invoicing/create-an-invoice', 'payments/connect-mpesa-daraja'],
      body: `
<p>Work through these steps once and every invoice and quotation you send afterwards will carry the right details.</p>

<h2>1. Complete your company profile</h2>
<p>Open ${path('Settings', 'Company profile')} and enter your legal business name, phone number, address and city. These print on every document. See ${doc('getting-started/set-up-your-company-profile', 'Set up your company profile')}.</p>

<h2>2. Add your logo and brand colours</h2>
<p>In ${path('Settings', 'Logo &amp; brand colors')}, upload a PNG, JPG, SVG or WebP logo (up to 5 MB) and pick your primary, secondary and highlight colours. The live preview shows how your document header will look.</p>

<h2>3. Tell clients how to pay you</h2>
<p>Under ${path('Settings', 'Payment options')}, add a bank account, bank paybill, M-Pesa till or any other instructions. To collect M-Pesa and card payments online, connect your gateways: ${doc('payments/connect-mpesa-daraja', 'M-Pesa Daraja')} and ${doc('payments/card-payments', 'card payments')}.</p>

<h2>4. Set your currency and tax</h2>
<p>Choose your default currency and whether you are VAT registered. You can still change the currency and tax on any single document. See ${doc('invoicing/currencies-and-tax', 'Currencies and tax')}.</p>

<h2>5. Add your first client</h2>
<p>Go to ${path('Clients', 'Add client')}, or type the client's details straight into a new invoice and tick the option to save them. See ${doc('team-and-clients/manage-clients', 'Manage clients')}.</p>

<h2>6. Send your first invoice</h2>
<p>Create an invoice, then use ${ui('Share pay link')} to send it by WhatsApp, SMS or email. Your client can pay online and the balance updates by itself. See ${doc('invoicing/create-an-invoice', 'Create an invoice')}.</p>

<h2>7. Invite your team (optional)</h2>
<p>Add colleagues under ${path('Team', 'Add team member')} and choose what each person can see or change. See ${doc('team-and-clients/add-team-members', 'Add team members')}.</p>

${tip('Install the app on your phone so you can share payment links and get payment alerts on the go. See <a href="/docs/account/install-the-app">Install the app</a>.')}
`,
    },
    {
      slug: 'dashboard-tour',
      title: 'A tour of the dashboard and navigation',
      description: 'Learn what each part of the dashboard shows, how the left navigation is organised, and where to find notifications, search and dark mode.',
      keywords: ['dashboard', 'navigation', 'menu', 'sidebar', 'home', 'overview', 'dark mode', 'theme', 'where is'],
      updated: UPDATED,
      appLink: { href: '/dashboard', label: 'Open dashboard' },
      related: ['team-and-clients/roles-and-permissions', 'messaging/notifications-and-push'],
      body: `
<p>The dashboard is the first page you see after signing in. It summarises what needs your attention today.</p>

<h2>Dashboard cards</h2>
${table(
  ['Card', 'What it shows'],
  [
    ['Active projects', 'Projects in progress, with the total number of projects.'],
    ['Active clients', 'Clients marked active, with the total in your directory.'],
    ['Pending tasks', 'Tasks not yet completed, and how many are done.'],
    ['Revenue collected', 'Money received on paid invoices.'],
    ['Outstanding balance', 'What clients still owe on unpaid invoices.'],
  ]
)}
<p>Below the cards you will find your <strong>recent projects</strong>, <strong>recent invoices</strong> and <strong>active team tasks</strong>. Use ${ui('View all')} on any list to open the full module. The ${ui('New project')} and ${ui('New invoice')} buttons at the top are shortcuts to the two most common actions.</p>

<h2>The left navigation</h2>
<p>The menu groups modules by job. You only see the modules your role allows.</p>
${table(
  ['Section', 'Modules'],
  [
    ['Main', 'Dashboard, Shared projects'],
    ['Billing', 'Invoices, Quotations, Expenses, Accounting'],
    ['Delivery', 'Projects, Calendar, Maintenance (recurring contracts)'],
    ['People', 'Team, Clients'],
    ['Workspace', 'Settings, Subscription, Audit log'],
  ]
)}
<p>At the bottom of the menu are your profile, the ${ui('Install app')} button, a ${ui('Help &amp; docs')} link that opens this help centre, and ${ui('Contact support')}.</p>
${tip('While you are on any page, the <strong>Guide for this page</strong> link at the bottom of the menu opens the help article for the module you are using.')}

<h2>Top bar</h2>
<ul>
  <li><strong>Notification bell</strong>: payments, invitations, deadlines and other alerts. See ${doc('messaging/notifications-and-push', 'Notifications and push alerts')}.</li>
  <li><strong>Theme toggle</strong>: switch between light and dark mode. Your choice is remembered on that device.</li>
  <li><strong>Menu button</strong> (on phones): opens and closes the left navigation.</li>
</ul>

<h2>Read-only banner</h2>
<p>If your subscription has ended, a banner appears at the top of every page. You can still view your records, but creating documents, downloading PDFs and printing are paused until you renew. See ${doc('account/subscription-and-plans', 'Subscription and plans')}.</p>
`,
    },
    {
      slug: 'set-up-your-company-profile',
      title: 'Set up your company profile, logo and document defaults',
      description: 'Add your business details, logo, brand colours, tax ID, number prefixes, default template and payment terms so every document is consistent.',
      keywords: ['settings', 'company details', 'logo', 'brand colours', 'branding', 'invoice prefix', 'numbering', 'template', 'footer', 'payment terms', 'tax id', 'kra pin', 'address'],
      updated: UPDATED,
      popular: true,
      appLink: { href: '/settings', label: 'Open settings' },
      related: ['invoicing/templates-and-branding', 'payments/payment-options-on-documents', 'invoicing/currencies-and-tax'],
      body: `
<p>Everything in ${path('Settings')} applies to your whole workspace. Only people with <em>Full manage</em> access to Settings (by default, the workspace owner) can change it.</p>

<h2>Company profile</h2>
${steps([
  `Open ${path('Settings')}.`,
  `Under ${ui('Company profile')}, enter your <strong>legal business name</strong> (required), official phone number, physical or postal address and city.`,
  `Click save at the bottom of the page.`,
])}

<h2>Logo and brand colours</h2>
${steps([
  `In ${ui('Logo &amp; brand colors')}, drag your logo into the upload box or click ${ui('Browse files')}. PNG, JPG, SVG and WebP up to 5 MB are accepted.`,
  `Pick a <strong>primary</strong> colour (main accent on invoices and quotes), a <strong>secondary</strong> colour (table headers and borders) and a <strong>highlight</strong> colour (badges).`,
  `Check the ${ui('Document header preview')}, then save.`,
])}
<p>To go back to a text-only header, use ${ui('Remove current logo and revert to text header')}.</p>

<h2>Tax details</h2>
<p>Enter your <strong>Tax ID</strong> (for example your KRA PIN). Tick ${ui('VAT registered')} if you charge VAT; new line items will then use 16% VAT by default. See ${doc('invoicing/currencies-and-tax', 'Currencies and tax')} and ${doc('invoicing/kra-etims', 'KRA eTIMS')}.</p>

<h2>Invoice and quotation defaults</h2>
${table(
  ['Setting', 'What it does'],
  [
    ['Invoice number prefix', 'Text before every invoice number, for example <code>INV</code> gives INV-2026-0001.'],
    ['Quotation number prefix', 'The same for quotations, for example <code>QUO</code>.'],
    ['Default document template', 'The layout used for new invoices, quotations and their receipts. You can change it on any document later.'],
    ['Default payment terms', 'Pre-filled on new invoices, for example “Payment is due within 30 days.”'],
    ['Standard footer notes', 'Printed at the bottom of documents.'],
    ['Default currency', 'Used for new documents. Each document can still use a different currency.'],
  ]
)}

<h2>Choose what prints on documents</h2>
<p>Under ${ui('Document display fields')} you can show or hide individual details, such as your email and address, the client's phone and tax ID, the VAT column, the discount line, the project reference, notes, terms and the tax verification QR code. Hidden fields stay saved; they are just not printed.</p>

${note('Receipts have their own display settings further down the page. See <a href="/docs/invoicing/payment-receipts">Payment receipts</a>.')}
`,
    },
  ],
};
