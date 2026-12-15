// ══════════════════════════════════════════════════════════════════════
// Platform administration guides — RESTRICTED.
// Only signed-in platform admins (SUPER_ADMIN) can see this category.
// It is excluded from the sitemap, public search, navigation and
// prev/next links, and returns 404 to everyone else.
// Public articles must never link here.
// ══════════════════════════════════════════════════════════════════════

import { DocCategorySource } from '../types';
import { ui, path, steps, tip, note, warn, table } from '../helpers';

const UPDATED = '2026-12-15';

export const platformAdmin: DocCategorySource = {
  slug: 'platform-admin',
  title: 'Platform administration',
  description: 'Run the platform: organizations, plans, platform payment gateways, messaging, SMS, broadcasts, maintenance, analytics and error logs.',
  icon: 'shield-check',
  restricted: 'platform-admin',
  articles: [
    {
      slug: 'overview',
      title: 'Getting started as a platform admin',
      description: 'What the Platform menu contains, who can use it, and how platform settings differ from each organization’s own settings.',
      keywords: ['super admin', 'platform admin', 'platform menu', 'administrator', 'operator', 'tenants', 'back office'],
      updated: UPDATED,
      appLink: { href: '/admin/analytics', label: 'Open platform analytics' },
      related: ['platform-admin/manage-organizations', 'platform-admin/subscription-plans'],
      body: `
<p>Platform admins run the service for every organization (tenant). When you sign in as a platform admin, the sidebar shows a ${ui('Platform')} section below the normal workspace menus.</p>

<h2>What is in the Platform menu</h2>
${table(
  ['Menu item', 'What you do there'],
  [
    [path('Platform', 'Analytics'), 'Website traffic, app usage, usage by location, and billing for each organization.'],
    [path('Platform', 'Organizations'), 'Add, suspend, activate and exempt organizations, and assign or renew their plans.'],
    [path('Platform', 'Plans'), 'Create and edit the subscription plans organizations can buy.'],
    [path('Platform', 'Payment gateways'), 'How organizations pay you: pay-per-document prices, M-Pesa, cards, PayPal and Google sign-in.'],
    [path('Platform', 'Messaging'), 'Platform email (SMTP) and WhatsApp used by organizations that don’t connect their own.'],
    [path('Platform', 'SMS'), 'Paid platform SMS gateways, the price per SMS and usage per organization.'],
    [path('Platform', 'Email broadcasts'), 'Announcements, promotions, changelogs and service notices sent to users.'],
    [path('Platform', 'Maintenance'), 'Maintenance windows with a banner, optional read-only mode and email notice.'],
    [path('Platform', 'Error log'), 'Server and browser errors, with the request and stack trace.'],
  ]
)}

<h2>Platform settings and workspace settings</h2>
<p>Settings under ${ui('Platform')} apply to the whole service. Each organization still manages its own company profile, payment gateways, email, WhatsApp and SMS under ${path('Settings')}. Credentials an organization connects itself are used before the platform ones, and are not billed against platform quotas.</p>

${note('Only users with the platform admin role can open any page under /admin, and only they can read these guides. Everyone else gets “Access denied”.')}
${warn('Platform admin accounts can change billing and messaging for every organization. Use a strong, unique password, and never share the account.')}
`,
    },
    {
      slug: 'manage-organizations',
      title: 'Manage organizations',
      description: 'Search and filter organizations, add a new one with its owner account, suspend or reactivate it, exempt it from fees, and assign or renew its plan.',
      keywords: ['organizations', 'tenants', 'add organization', 'suspend', 'activate', 'whitelist', 'fee exempt', 'change plan', 'renew subscription', 'scan expirations'],
      updated: UPDATED,
      appLink: { href: '/admin/tenants', label: 'Open organizations' },
      related: ['platform-admin/subscription-plans', 'platform-admin/platform-analytics'],
      body: `
<p>${path('Platform', 'Organizations')} lists every organization, with its contact, current plan, number of users and projects, status and creation date. Search by name, slug, email, tax PIN or city, or filter by the date it was created.</p>

<h2>Add an organization</h2>
${steps([
  `Click ${ui('Add organization')}.`,
  `Under ${ui('Organization details')}, enter the company name and organization email. Phone, address, city, tax ID and a subscription plan are optional.`,
  `Under ${ui('Owner credentials')}, enter the owner’s first and last name, login email and an initial password of at least 8 characters.`,
  'Save. Give the owner their login details securely and ask them to change the password after they sign in.',
])}

<h2>Statuses</h2>
${table(
  ['Status', 'Meaning'],
  [
    ['Active', 'The organization can use everything its plan allows.'],
    ['Expired / Cancelled', 'The subscription has lapsed. The workspace is view-only until it is renewed, but users can still create individual pay-per-document invoices and quotations.'],
    ['Suspended', 'You suspended it. Its users see “Your organization account has been suspended by the platform administrator.”'],
    ['Fee exempt', 'Exempt from subscription fees. The organization is never blocked for an expired subscription.'],
  ]
)}

<h2>Row actions</h2>
<ul>
  <li><strong>${ui('Plan')}</strong>: assign or renew a plan. Choose the plan and a validity period (1, 3, 6, 12 or 24 months). The billing period updates immediately.</li>
  <li><strong>${ui('Suspend')} / ${ui('Activate')}</strong>: block or restore access for the whole organization. Both actions are recorded in its audit log.</li>
  <li><strong>${ui('Whitelist')} / ${ui('Exempt')}</strong>: turn the subscription fee exemption on or off, for example for partners or internal test accounts.</li>
</ul>

<h2>Scan expirations</h2>
<p>Expiry checks run automatically every day. Click ${ui('Scan expirations')} to run them now. The scan:</p>
<ul>
  <li>sends 3-day renewal reminders;</li>
  <li>auto-renews subscriptions that have a saved card;</li>
  <li>expires lapsed subscriptions;</li>
  <li>issues renewal invoices.</li>
</ul>
<p>A summary of what it did appears when it finishes.</p>
${tip('Use Analytics → Usage &amp; billing per organization to see how active an organization is before you suspend or exempt it.')}
`,
    },
    {
      slug: 'subscription-plans',
      title: 'Create and edit subscription plans',
      description: 'Set plan names, tiers, billing cadence, KES and USD prices, user, project and storage limits, and monthly email and WhatsApp allowances.',
      keywords: ['plans', 'pricing', 'subscription plan', 'tier', 'starter', 'professional', 'enterprise', 'billing cadence', 'limits', 'quota', 'usd price'],
      updated: UPDATED,
      appLink: { href: '/admin/plans', label: 'Open plans' },
      related: ['platform-admin/manage-organizations', 'platform-admin/platform-payment-gateways'],
      body: `
<p>${path('Platform', 'Plans')} lists the plans organizations can choose on their Subscription page and on the public pricing page.</p>

<h2>Create a plan</h2>
${steps([
  `Click ${ui('Create subscription plan')}.`,
  'Enter a plan name, such as Starter, Growth Pro or Enterprise, and choose the system tier: Starter, Professional or Enterprise.',
  'Choose the billing cadence: monthly, quarterly, every 6 months, annually or a custom number of months.',
  `Enter the ${ui('Price (KES — Kenya)')}. ${ui('Price (USD — global visitors)')} is optional; leave it blank to convert from KES automatically at the platform KES/USD rate.`,
  'Set the limits: max users, max projects, storage (MB), and the free platform emails and WhatsApp messages per month.',
  `Add a short description of what the plan includes, then click ${ui('Save Plan')}.`,
])}

<h2>Edit or retire a plan</h2>
<p>Click a plan’s edit button to change it, then ${ui('Update Plan')}. Use the status toggle to deactivate a plan. Inactive plans are no longer offered to organizations.</p>
${note('Free platform message allowances in a plan apply only when an organization sends through the platform email or WhatsApp account. Organizations that connect their own credentials are not counted.')}
`,
    },
    {
      slug: 'platform-payment-gateways',
      title: 'Platform payment gateways and pay-per-document pricing',
      description: 'Set pay-per-document prices and configure how organizations pay the platform: M-Pesa Daraja (STK and C2B), card checkout, PayPal and Google sign-in.',
      keywords: ['payment gateways', 'pay per document', 'ppd', 'daraja', 'mpesa', 'c2b', 'paybill', 'till', 'paystack', 'stripe', 'flutterwave', 'paypal', 'google oauth', 'exchange rate'],
      updated: UPDATED,
      appLink: { href: '/admin/payment-settings', label: 'Open payment gateways' },
      related: ['platform-admin/subscription-plans', 'platform-admin/manage-organizations'],
      body: `
<p>${path('Platform', 'Payment gateways')} controls how organizations pay <em>you</em> for subscriptions and pay-per-document use. It is separate from the gateways each organization connects to get paid by its own clients.</p>

<h2>Pay-per-document pricing</h2>
<p>Set the ${ui('Price per invoice (KES)')} and ${ui('Price per quotation (KES)')} charged to organizations without an active subscription. The USD prices are optional; when they are blank they are converted from KES.</p>

<h2>Google sign-in</h2>
<p>Enter a Google OAuth client ID and client secret to let users sign up and sign in with Google. Add this site’s callback URL as an authorised redirect URI in the Google Cloud console.</p>

<h2>Safaricom M-Pesa (Daraja)</h2>
${steps([
  `Choose the ${ui('Environment')}: ${ui('Sandbox (Testing)')} or ${ui('Production (Live)')}.`,
  `Choose the shortcode type, ${ui('Paybill')} or ${ui('Buy Goods / Till')}, and enter the business shortcode or till number.`,
  'Enter the Daraja passkey, consumer key and consumer secret for STK Push.',
  'For C2B, leave the C2B fields blank to reuse the STK settings, or enter a separate C2B shortcode and app keys.',
  `Choose the ${ui('Default validation response type')}. ${ui('Completed')} (recommended) accepts a payment even when validation can’t be reached.`,
  'Save, then register the platform C2B validation and confirmation URLs shown on the page with Safaricom.',
])}

<h2>Card checkout and recurring billing</h2>
<p>Choose the provider (Paystack, Stripe or Flutterwave) and enter the public and secret keys.</p>
<ul>
  <li>Paystack supports saved cards and automatic renewal. Choose its currency, and copy the ${ui('Paystack webhook URL')} into your Paystack dashboard.</li>
  <li>Use test keys (<code>pk_test_…</code>, <code>sk_test_…</code>) until you are ready to go live.</li>
</ul>

<h2>PayPal and exchange rate</h2>
<p>Enter the PayPal business email, settlement currency and REST client ID and secret. ${ui('Exchange rate (KES per 1 USD)')} is used wherever USD prices are left blank.</p>

${warn('Secrets are encrypted at rest and shown as “saved”. Leave a secret field blank to keep the stored value; typing in it replaces it.')}
`,
    },
    {
      slug: 'platform-email-and-whatsapp',
      title: 'Platform email (SMTP) and WhatsApp API',
      description: 'Configure the shared SMTP server and Meta WhatsApp Business Cloud API, set up the webhook and message template, and monitor monthly quota usage.',
      keywords: ['smtp', 'platform email', 'whatsapp cloud api', 'meta', 'webhook', 'verify token', 'message template', 'quota', 'allowance', 'notifications'],
      updated: UPDATED,
      appLink: { href: '/admin/notifications', label: 'Open messaging settings' },
      related: ['platform-admin/platform-sms', 'platform-admin/subscription-plans'],
      body: `
<p>${path('Platform', 'Messaging')} sets up the email server and WhatsApp account used by organizations that have not connected their own. Platform sends count against each organization’s monthly allowance.</p>

<h2>Platform email server (SMTP)</h2>
${steps([
  `Turn on ${ui('Enable Platform Email')}.`,
  `Enter the SMTP host, port, username and password (or app password). Tick ${ui('Use SSL/TLS (Port 465)')} when you use port 465.`,
  'Set the default sender name and sender email address.',
  `Optionally enter an address under ${ui('Send verification email')} and click ${ui('Test platform SMTP')}.`,
])}
<p>Leave the host blank to use the server’s default mail settings.</p>

<h2>WhatsApp Business Cloud API (Meta)</h2>
${steps([
  `Turn on ${ui('Enable Platform WhatsApp')}.`,
  'Enter the phone number ID, the business account ID (optional), the Graph API version and a permanent system user access token.',
  'Add the Meta app secret (recommended). It turns on signature checks for incoming webhooks.',
  `In Meta Developers, go to ${path('WhatsApp', 'Configuration', 'Webhooks')}, paste the ${ui('Callback URL')} and ${ui('Verify token')} from this page, subscribe to <code>messages</code>, and click Verify and save.`,
  `Wait for the status to change from ${ui('Pending Meta Verification')} to ${ui('Webhook Verified')}.`,
])}
${warn('“Regenerate URL &amp; verify token” invalidates the current values immediately. Paste the new ones into Meta straight away.')}

<h2>Message template</h2>
<p>Business-initiated WhatsApp messages need an approved template. The page shows a sample Utility template named <code>platform_invoice_reminder</code>, with its exact body and sample values. Copy it into ${path('WhatsApp Manager', 'Message templates')}, then enter the approved template name and language code here.</p>

<h2>Allowances and usage</h2>
<p>${ui('Pay-per-document free allowances')} sets the monthly free emails and WhatsApp messages for organizations without a subscription. Plan allowances are set on each plan.</p>
<p>The ${ui('Monthly platform usage')} table shows, for each organization:</p>
<ul>
  <li>its package;</li>
  <li>whether it uses platform or custom email and WhatsApp;</li>
  <li>how many messages it has sent this month;</li>
  <li>whether sending is blocked because it reached its quota.</li>
</ul>
`,
    },
    {
      slug: 'platform-sms',
      title: 'Platform SMS gateways and billing',
      description: 'Offer paid platform SMS to organizations: connect providers, set the price per SMS and limits, test delivery, and track usage, charges and failures.',
      keywords: ['sms', 'platform sms', 'africas talking', 'twilio', 'texin', 'textsms', 'mobile sasa', 'sender id', 'price per sms', 'unbilled', 'sms consent'],
      updated: UPDATED,
      appLink: { href: '/admin/sms', label: 'Open platform SMS' },
      related: ['platform-admin/platform-email-and-whatsapp', 'platform-admin/manage-organizations'],
      body: `
<p>${path('Platform', 'SMS')} lets organizations send SMS through your gateway as a paid add-on instead of connecting their own.</p>

<h2>Turn on paid platform SMS</h2>
${steps([
  `Switch on ${ui('Paid platform SMS')}. It is off by default.`,
  `Set the ${ui('Price per SMS (KES)')}. The minimum is KES 1.00 per 160-character part.`,
  `Choose a ${ui('Primary provider')}, or leave ${ui('First enabled provider')}.`,
  `Set the ${ui('Unbilled limit per organization (KES)')}. Platform SMS pauses for an organization when its unbilled charges reach this amount (0 means no limit). Also set the maximum SMS parts per message.`,
  'Enable one or more providers and enter their credentials: Africa’s Talking, Texin SMS, TextSMS Kenya, Mobile Sasa, Twilio, or a generic HTTP gateway.',
  `Use ${ui('Test')} with a phone number to send a test message, or leave the number blank to check the credentials only.`,
])}
${note('Organizations must accept the price before they can use platform SMS. If you change the price, they must accept it again.')}

<h2>Monitor usage</h2>
<ul>
  <li><strong>Daily SMS volume</strong>: messages sent over the last 30 days.</li>
  <li><strong>By provider</strong>: messages sent and failed, and the success rate, for each provider this month.</li>
  <li><strong>Organizations using SMS</strong>: each organization’s billing mode, consent, messages sent and charges this month, and its unbilled amount.</li>
  <li><strong>Recent failures</strong>: the recipient, provider, message type and error for recent failed messages.</li>
</ul>
`,
    },
    {
      slug: 'email-broadcasts',
      title: 'Send email broadcasts',
      description: 'Compose announcements, promotions, changelogs and service notices, choose the audience, test, schedule or send, and read delivery, open and click reports.',
      keywords: ['broadcast', 'newsletter', 'email campaign', 'announcement', 'promotion', 'changelog', 'service notice', 'schedule email', 'open rate', 'unsubscribe', 'audience'],
      updated: UPDATED,
      appLink: { href: '/admin/broadcasts/new', label: 'New broadcast' },
      related: ['platform-admin/maintenance-windows', 'platform-admin/platform-email-and-whatsapp'],
      body: `
<p>${path('Platform', 'Email broadcasts')} sends emails to the users of your platform. The dashboard shows the last 30 days:</p>
<ul>
  <li>emails delivered;</li>
  <li>open and click rates;</li>
  <li>the audience you can reach;</li>
  <li>a monthly chart and recent unsubscribes.</li>
</ul>

<h2>Compose a broadcast</h2>
${steps([
  `Click ${ui('New broadcast')}. Enter an internal name and choose a type: Announcement, Promotion / offer, Product update / changelog, Service notice or Scheduled maintenance.`,
  'Write the subject line (keep it under about 60 characters) and the optional preview text.',
  `Write the message in the editor. Use the ${ui('Tokens')} menu to insert <code>{{first_name}}</code>, <code>{{organization}}</code> or <code>{{email}}</code>; each one is replaced for every recipient. An unsubscribe link is added automatically.`,
  'Set the sender’s From name and an optional reply-to email.',
])}

<h2>Choose the audience</h2>
<ul>
  <li><strong>Send to</strong>: organization owners, all users, or selected roles.</li>
  <li><strong>Organization billing</strong>: all organizations, subscription only, or pay-per-document only.</li>
  <li><strong>Plans</strong>: tick plans to limit the audience. Leave them all unticked to include every plan.</li>
  <li>Choose whether to include suspended or expired organizations and client-portal users.</li>
</ul>
<p>${ui('Recipients')} updates as you change these options.</p>
${note('Promotions, announcements and changelogs always skip users who unsubscribed. A service notice can be marked as essential to reach people who unsubscribed from product updates. Scheduled maintenance emails always reach everyone in the audience and carry no unsubscribe link.')}

<h2>Test, schedule or send</h2>
<ul>
  <li><strong>${ui('Preview email')}</strong>: shows the email in mobile and desktop widths.</li>
  <li><strong>${ui('Send a test to')}</strong>: sends a copy to an address you enter.</li>
  <li><strong>${ui('Save draft')}</strong>: keeps your work without sending.</li>
  <li><strong>${ui('Schedule')}</strong>: pick both a date and a time in your local time, at least 5 minutes ahead.</li>
  <li><strong>${ui('Send now')}</strong>: starts sending in the background.</li>
</ul>

<h2>Read the report</h2>
<p>Open a broadcast to see:</p>
<ul>
  <li>emails delivered, and recipients skipped because they unsubscribed;</li>
  <li>open and click rates, and failures and unsubscribes;</li>
  <li>engagement over time and the top links;</li>
  <li>results by user role, and delivery failures.</li>
</ul>
<p>Export recipients as CSV.</p>
<p>From the report you can view, edit, pause, resume, unschedule, cancel, duplicate or delete the broadcast, depending on its status.</p>
${tip('Open rates are estimates. Some mail apps block tracking images, and some privacy features open every email automatically.')}
`,
    },
    {
      slug: 'maintenance-windows',
      title: 'Schedule platform maintenance',
      description: 'Check system health, announce maintenance with a banner, pause editing in read-only mode, email users in advance, and start, extend or end a window.',
      keywords: ['maintenance', 'system health', 'server status', 'downtime', 'read only', 'halt edits', 'banner', 'maintenance email', 'extend maintenance', 'outage notice'],
      updated: UPDATED,
      appLink: { href: '/admin/maintenance', label: 'Open maintenance' },
      related: ['platform-admin/email-broadcasts', 'platform-admin/error-logs'],
      body: `
<p>${path('Platform', 'Maintenance')} shows what is running now, whether editing is paused, and the next announced window. Times show in your local time. In emails, each recipient sees their own time zone, or UTC when they have not set one.</p>

<h2>Schedule a window</h2>
${steps([
  `Click ${ui('Schedule maintenance')}. Enter a title and choose when it starts and ends (in your time zone).`,
  'Add a description of what is changing. Users see it under “Details” in the banner and in the email.',
  `Tick ${ui('Halt all edits (read-only mode)')} if users must not change data while you work.`,
  `Choose how early the ${ui('Advance-notice banner')} appears. Users can dismiss this banner; the banner shown while maintenance runs can’t be dismissed.`,
  `Optionally tick ${ui('Email users about this maintenance')} and choose the audience, the same way as for broadcasts. It reaches everyone in that audience, including people who unsubscribed from other emails. Preview it, send a test, then save. The email is sent when you save.`,
])}

<h2>Read-only mode</h2>
<p>When edits are halted, users can sign in and view data, but they can’t create, edit or delete anything until the window ends. Platform admins are not affected. Payment provider callbacks are still accepted, so payments are not lost.</p>

<h2>Manage a window</h2>
<p>From the list, use these actions:</p>
<ul>
  <li><strong>${ui('Start now')}</strong>: starts the window straight away.</li>
  <li><strong>${ui('End now')}</strong>: ends a running window.</li>
  <li><strong>${ui('Extend')}</strong>: adds 15 minutes, 30 minutes, or 1, 2 or 4 hours.</li>
  <li><strong>${ui('Edit')}</strong>, <strong>${ui('Cancel')}</strong> or <strong>${ui('Delete')}</strong>.</li>
</ul>
<p>Changes reach users within a few seconds. When you edit a window that already sent an email, tick ${ui('Email the updated details again when I save')} to send the new details.</p>

<h2>System health</h2>
<p>The top of the maintenance pages shows the health of the platform, so you can decide whether maintenance is needed and check that everything recovered afterwards. It refreshes every minute; click ${ui('Refresh')} to check now.</p>
${table(
  ['Area', 'What it shows'],
  [
    ['Application', 'Processes online, version, runtime, uptime, event loop delay and restarts.'],
    ['Server', 'CPU load, memory and disk use, and server uptime.'],
    ['Database', 'Response time, connections, pool, size and version.'],
    ['Background jobs', 'Waiting, running and failed jobs, and when the scheduler last ran.'],
    ['Storage', 'Space used, provider and number of files.'],
    ['Processes', 'Memory, CPU, uptime and restarts for each app process.'],
    ['Integrations', 'Whether payment, email, WhatsApp and SMS connections are working.'],
  ]
)}
<p>Each area shows <strong>Healthy</strong>, <strong>Warning</strong>, <strong>Down</strong> or <strong>Not configured</strong>. The status next to the title sums them up: <strong>All systems operational</strong>, <strong>Degraded</strong> or <strong>Outage</strong>. Areas that aren’t configured don’t count.</p>
`,
    },
    {
      slug: 'platform-analytics',
      title: 'Platform analytics',
      description: 'Website traffic, app usage, usage by location and per-organization billing, filtered by period, organization and location, with CSV export.',
      keywords: ['analytics', 'traffic', 'page views', 'visitors', 'active users', 'campaigns', 'utm', 'countries', 'mrr', 'platform revenue', 'usage', 'export'],
      updated: UPDATED,
      appLink: { href: '/admin/analytics', label: 'Open analytics' },
      related: ['platform-admin/manage-organizations', 'platform-admin/subscription-plans'],
      body: `
<p>${path('Platform', 'Analytics')} brings together traffic, usage and billing for the whole platform.</p>

<h2>Filters</h2>
<p>Choose:</p>
<ul>
  <li>a period, or a from and to date;</li>
  <li>how to group the charts: auto, day, week or month;</li>
  <li>an organization, a country and a state or region.</li>
</ul>
<p>Search finds organizations, documents and references. Click a location to filter the whole page to it. ${ui('Reset filters')} clears everything.</p>

<h2>Sections</h2>
${table(
  ['Section', 'What it shows'],
  [
    ['Website traffic', 'Page views, unique visitors, top pages, traffic sources, campaigns, devices, browsers, countries and cookie consent.'],
    ['Application usage', 'Active users, the most used modules, organizations ranked by activity, and payment portal pages.'],
    ['Usage by location', 'Website and app views, active organizations and portal views by country, or by state and region.'],
    ['Usage &amp; billing per organization', 'Plan and status, last active, invoices, quotations, pay-per-document charges, platform revenue and client payments. Sort by any of these.'],
    ['Platform billing', 'Revenue from subscriptions and pay-per-document invoices and quotations, subscription health, and collections by payment method.'],
  ]
)}
${note('Visits from search engine bots and other automated tools are not counted. Visitors who decline analytics cookies count as page views but not as unique visitors.')}
<p>Use the export to download the data for the current filters.</p>
`,
    },
    {
      slug: 'error-logs',
      title: 'Read the system error log',
      description: 'Find server and browser errors by severity, see the request, user and IP, and open the stack trace when you investigate a problem a user reports.',
      keywords: ['error log', 'exceptions', '500 error', 'stack trace', 'debug', 'fatal', 'warn', 'reference id', 'diagnostics'],
      updated: UPDATED,
      appLink: { href: '/admin/error-logs', label: 'Open error log' },
      related: ['platform-admin/maintenance-windows', 'platform-admin/overview'],
      body: `
<p>${path('Platform', 'Error log')} records errors from the server and from users’ browsers.</p>

<h2>Severity levels</h2>
${table(
  ['Severity', 'Meaning'],
  [
    ['FATAL', 'A process crashed. Investigate straight away.'],
    ['ERROR', 'A server error (5xx). The user saw an error page.'],
    ['WARN', 'A client or operational problem (4xx), such as a failed validation or a missing record.'],
  ]
)}

<h2>Investigate an error</h2>
${steps([
  `Filter by severity and click ${ui('Filter')}.`,
  'Match the time, the HTTP request and the user. If the user saw an error page, ask for the reference shown on it and find the entry with that reference.',
  `Click ${ui('View Trace')} to see the stack trace.`,
])}
${tip('If many users report the same problem, schedule a maintenance window with a banner while you fix it.')}
`,
    },
  ],
};
