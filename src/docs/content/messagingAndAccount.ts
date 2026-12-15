import { DocCategorySource } from '../types';
import { ui, path, steps, tip, note, warn, table, doc, qa } from '../helpers';

const UPDATED = '2026-12-14';

export const messaging: DocCategorySource = {
  slug: 'messaging',
  title: 'Messaging & notifications',
  description: 'Send invoices, reminders and receipts by email, WhatsApp and SMS, and control the alerts you get in the app and on your devices.',
  icon: 'comment-message',
  articles: [
    {
      slug: 'email-delivery',
      title: 'Email delivery: platform email or your own SMTP',
      description: 'Send invoices, reminders and receipts from the platform with no setup, or from your own domain through Gmail, Microsoft 365, Zoho or cPanel SMTP.',
      keywords: ['email', 'smtp', 'gmail', 'outlook', 'microsoft 365', 'zoho', 'sender name', 'reply-to', 'email not received', 'custom domain email'],
      updated: UPDATED,
      appLink: { href: '/settings', label: 'Open settings' },
      related: ['invoicing/payment-reminders', 'troubleshooting/messages-not-delivered'],
      body: `
${table(
  ['Option', 'Setup', 'Limits'],
  [
    ['Use Platform Email', 'None. Messages show your company name.', 'Counts towards your plan\'s monthly email allowance.'],
    ['Use Custom SMTP Credentials', 'Enter your mail server details.', 'No platform limits. Mail comes from your own domain.'],
  ]
)}

<h2>Use your own mail server</h2>
${steps([
  `Open ${path('Settings', 'Outbound email delivery')} and choose ${ui('Use Custom SMTP Credentials')}.`,
  'Enter the SMTP host and port. Tick “Use SSL/TLS” for port 465.',
  'Enter your SMTP username and password. For Gmail and Microsoft 365, use an app password.',
  'Set the sender display name, sender email and an optional reply-to address.',
  `Enter a test email address and click ${ui('Test custom SMTP')}.`,
  'Save your settings.',
])}
${tip('The <strong>Recent outbound notifications</strong> table at the bottom of Settings shows every email, WhatsApp message and SMS with its delivery status.')}
`,
    },
    {
      slug: 'whatsapp',
      title: 'WhatsApp messages: platform number or your own',
      description: 'Send payment links, reminders and receipts on WhatsApp through the shared platform number, or connect your own WhatsApp Business Cloud API.',
      keywords: ['whatsapp', 'whatsapp business', 'meta', 'cloud api', 'template', 'webhook', 'phone number id', 'access token', 'error 132000'],
      updated: UPDATED,
      appLink: { href: '/settings', label: 'Open settings' },
      related: ['invoicing/payment-reminders', 'troubleshooting/messages-not-delivered'],
      body: `
<h2>Choose how to send</h2>
${table(
  ['Option', 'Setup', 'Limits'],
  [
    ['Use Platform WhatsApp API', 'None. Messages say they are sent on behalf of your company.', 'Your plan\'s monthly WhatsApp allowance.'],
    ['Use Own WhatsApp API Credentials', 'A Meta WhatsApp Business Cloud API app and an approved template.', 'No platform limits; messages come from your own number.'],
  ]
)}

<h2>Use the platform number</h2>
<p>In ${path('Settings', 'WhatsApp Business API &amp; automated reminders')}, tick ${ui('Enable WhatsApp')}, choose ${ui('Use Platform WhatsApp API')} and save. The panel shows how many free messages you have used this month.</p>

<h2>Connect your own WhatsApp Business number</h2>
${steps([
  `Choose ${ui('Use Own WhatsApp API Credentials')}.`,
  'From your Meta app, enter the phone number ID, a permanent access token and (recommended) the app secret. The business account ID is optional.',
  `In Meta: <strong>WhatsApp → Configuration → Webhooks</strong>, paste the ${ui('Workspace callback URL')} and ${ui('Workspace verify token')} shown in Settings, verify, and subscribe to <code>messages</code>.`,
  'In WhatsApp Manager, create a <strong>Utility</strong> template with no header or buttons, using the exact body shown in Settings (copy it with Copy template body). Wait for Meta to approve it.',
  'Enter the approved template name and language code (for example <code>en_US</code>).',
  `Enter a test number and click ${ui('Verify WhatsApp connection')}, then save.`,
])}
${warn('Use the template variables {{1}}–{{5}} once each, in order, with text before the first and after the last. Anything else causes Meta error #132000.')}

<h2>Automatic WhatsApp messages</h2>
<p>Tick ${ui('Automatically send WhatsApp payment links when recurring invoices are generated or due')} for recurring contracts. WhatsApp receipts follow your ${doc('invoicing/payment-receipts', 'receipt settings')}.</p>
`,
    },
    {
      slug: 'sms',
      title: 'SMS: your own gateway or paid platform SMS',
      description: 'Send payment links, reminders and payment confirmations by SMS using Africa\'s Talking, TextSMS, Mobile Sasa, Twilio or paid platform SMS.',
      keywords: ['sms', 'text message', 'africas talking', 'twilio', 'textsms', 'mobile sasa', 'bulk sms', 'sms cost', 'sms charges'],
      updated: UPDATED,
      appLink: { href: '/settings/sms', label: 'Open SMS settings' },
      related: ['invoicing/payment-reminders', 'messaging/whatsapp'],
      body: `
<p>Open ${path('Settings', 'SMS messaging', 'Manage SMS')} and tick ${ui('Enable SMS')}. Then choose one option:</p>

<h2>Use your own SMS gateway</h2>
${steps([
  `Choose ${ui('Use my own SMS gateway')}.`,
  'Pick your provider (Africa\'s Talking, TextSMS, Mobile Sasa, Twilio or another HTTP gateway) and enter the credentials and sender ID from your provider.',
  `Click ${ui('Test SMS')}, then ${ui('Save SMS settings')}.`,
])}
<p>You pay your provider directly. The platform does not charge for these messages.</p>

<h2>Use paid platform SMS</h2>
<p>No setup is needed. Each SMS part is charged at the price shown and added to your next subscription invoice or pay-per-document payment. You must accept the price before sending.</p>
<ul>
  <li>One SMS holds up to 160 standard characters, or 70 if the text has emoji or special characters. Longer messages are split and each part is charged.</li>
  <li>Only messages delivered to the gateway are charged. Failed sends are free.</li>
  <li>Unbilled charges have a cap; sending pauses at the cap until your next invoice is paid.</li>
</ul>

<h2>Automatic SMS</h2>
<p>You can send the payment link when recurring invoices are issued and fall due, and a confirmation when a client payment is received. The ${ui('Recent SMS')} table shows the last 25 messages with parts, status and charge.</p>
`,
    },
    {
      slug: 'notifications-and-push',
      title: 'Notifications and push alerts',
      description: 'Get alerts for payments, invitations and deadlines in the app and as push notifications on your phone or computer, with quiet hours.',
      keywords: ['notifications', 'push', 'alerts', 'bell', 'quiet hours', 'mute', 'iphone notifications', 'android notifications', 'desktop notifications', 'pause'],
      updated: UPDATED,
      appLink: { href: '/notifications', label: 'Open notifications' },
      related: ['account/install-the-app', 'projects/tasks-and-milestones'],
      body: `
<p>The bell in the top bar shows your latest notifications. Open ${path('Notifications')} for the full inbox: filter ${ui('All')} or ${ui('Unread')}, ${ui('Mark all as read')} or ${ui('Clear read')}.</p>

<h2>Turn on push notifications</h2>
${steps([
  `Open ${path('Notifications', 'Settings')}.`,
  `Under ${ui('Push on this device')}, click ${ui('Turn on')} and allow notifications when your browser asks.`,
  `Click ${ui('Send test')} to check it works.`,
  'Repeat on each phone, browser or computer you use.',
])}
${note('On iPhone and iPad (iOS 16.4 or later), open the site in Safari, tap Share → Add to Home Screen, open the app from your Home Screen, and turn on push from there.')}

<h2>Control what you receive</h2>
<ul>
  <li><strong>All notifications</strong>: switch everything off for your account.</li>
  <li><strong>Pause push notifications</strong> for 1 hour up to 1 week. Notifications still collect in the bell.</li>
  <li><strong>Quiet hours</strong>: no push alerts between set times each day, in your time zone.</li>
  <li><strong>What to notify me about</strong>: choose in-app and push separately for each type of notification.</li>
</ul>
<p>${ui('Devices receiving push')} lists your devices; click ${ui('Remove')} to stop sending to one.</p>

<h2>Email preferences</h2>
<p>Billing emails (subscription reminders, renewal invoices, payment confirmations, and invoices and receipts from organizations) and maintenance notices are always sent.</p>
<p>Under ${ui('Email')} you can turn off:</p>
<ul>
  <li><strong>Product updates</strong>: product news, offers, announcements and service notices.</li>
  <li><strong>Project invitations</strong>.</li>
</ul>
<p>Every product update has an unsubscribe link at the bottom. If you don’t get product updates, emails from us show a small “Get product updates” link; it opens a page where you confirm before anything changes.</p>

<h2>Notifications are blocked</h2>
<p>Click the lock or settings icon next to the address bar, set Notifications to Allow, and reload. On phones, allow notifications for the browser or installed app in your system settings.</p>
`,
    },
  ],
};

export const account: DocCategorySource = {
  slug: 'account',
  title: 'Account, plans & security',
  description: 'Manage your subscription, pay-per-document billing, profile, password, audit log and the installable app.',
  icon: 'user-circle',
  articles: [
    {
      slug: 'subscription-and-plans',
      title: 'Subscription, plans and renewals',
      description: 'See your plan and usage, renew by M-Pesa, card or PayPal, save cards for auto-renewal, change plans, cancel, and understand read-only mode.',
      keywords: ['subscription', 'plan', 'renew', 'upgrade', 'downgrade', 'change plan', 'cancel subscription', 'billing', 'auto renew', 'saved card', 'paypal', 'expired', 'read only', 'trial'],
      updated: UPDATED,
      popular: true,
      appLink: { href: '/subscription', label: 'Open subscription' },
      related: ['account/pay-per-document', 'troubleshooting/read-only-mode'],
      body: `
<p>${path('Subscription')} is available to the workspace owner. It shows your plan, status, renewal dates and usage: team members, active projects, storage, and platform emails and WhatsApp messages this month.</p>

<h2>Renew or extend</h2>
${steps([
  `Click ${ui('Renew now')}, ${ui('Renew early')} or ${ui('Extend subscription')}.`,
  'Choose how to pay: M-Pesa, card or PayPal.',
  'Complete the payment. Your access is extended as soon as the payment is confirmed.',
])}
<p>Every renewal appears in ${ui('Billing history')}, with a receipt for paid invoices and ${ui('Pay now')} for unpaid ones.</p>

<h2>Save a card and auto-renew</h2>
<p>Under ${ui('Saved payment cards &amp; auto-renewal')}, click ${ui('Add new card')}. Paystack places a small verification charge that is refunded automatically. Mark a card as default, and turn on auto-renew so renewals are charged without you lifting a finger. Recent charge attempts and any errors are listed below.</p>

<h2>Change plan</h2>
<p>Under ${ui('Available plans')}, choose ${ui('Switch to …')} on another plan, or ${ui('Switch to pay-per-document')}. Prices are shown in KES or USD.</p>

<h2>Cancel</h2>
<p>Click ${ui('Cancel')}, optionally give a reason, and confirm. Creating new invoices, quotations and expenses, PDF downloads and printing stop. <strong>Your records and files are kept</strong> and come back as soon as you renew.</p>
`,
    },
    {
      slug: 'pay-per-document',
      title: 'Pay-per-document: unlock a single invoice or quotation',
      description: 'Create invoices and quotations without a monthly plan and pay a small fee by M-Pesa only when you need the PDF.',
      keywords: ['pay per document', 'pay as you go', 'single invoice', 'one invoice', 'unlock pdf', 'no subscription', 'payg'],
      updated: UPDATED,
      related: ['account/subscription-and-plans', 'invoicing/create-an-invoice'],
      body: `
<p>With pay-per-document, there is no monthly fee. You can draft and preview invoices and quotations for free, and pay only when you want to download, print or share one.</p>
${steps([
  'Create the invoice or quotation as usual.',
  `Click ${ui('Pay KES … &amp; Download PDF')}.`,
  'Enter your M-Pesa number and confirm the prompt on your phone with your PIN.',
  'The document unlocks. Download, print and share it as often as you like.',
])}
<ul>
  <li>You can still edit an unlocked document. Only its number stays fixed.</li>
  <li>No client or project setup is needed.</li>
  <li>Pay-per-document workspaces use Invoices, Quotations, Clients and Settings. Switch to a plan from ${path('Subscription')} to get projects, teams and more.</li>
</ul>
${tip('On a plan whose subscription has lapsed? You can still create and unlock a single new invoice or quotation from the read-only banner.')}
`,
    },
    {
      slug: 'profile-and-security',
      title: 'Your profile, password and sign-in',
      description: 'Update your name, phone and M-Pesa number, change your password, sign in with Google, and sign out of a device.',
      keywords: ['profile', 'password', 'change password', 'reset password', 'google login', 'sign out', 'logout', 'phone number', 'security', 'email change'],
      updated: UPDATED,
      appLink: { href: '/profile', label: 'Open profile' },
      related: ['account/audit-log', 'team-and-clients/add-team-members'],
      body: `
<p>Click your name at the bottom of the left menu to open ${path('Profile')}.</p>
<h2>Contact information</h2>
<p>Update your first and last name, your phone number (for alerts and SMS) and your M-Pesa number (for payouts and expense reimbursements), then click ${ui('Save contact details')}. To change your sign-in email, ask your workspace administrator.</p>
<h2>Change your password</h2>
${steps([
  'Enter your current password.',
  'Enter a new password of at least 8 characters, mixing letters, numbers and symbols.',
  `Confirm it and click ${ui('Change password')}.`,
])}
<h2>Sign in with Google</h2>
<p>If your workspace was created with Google, or your email matches your Google account, use <strong>Continue with Google</strong> on the sign-in page.</p>
<h2>Sign out</h2>
<p>Click ${ui('Sign out')} on your profile page. Always sign out on shared computers.</p>
${note('Repeated failed sign-in attempts are temporarily blocked to protect your account. Wait a few minutes and try again.')}
`,
    },
    {
      slug: 'audit-log',
      title: 'Audit log: who did what and when',
      description: 'Review every create, update, delete, sign-in, payment and settings change in your workspace, filtered by date and action.',
      keywords: ['audit', 'activity log', 'history', 'who changed', 'security log', 'login history', 'compliance'],
      updated: UPDATED,
      appLink: { href: '/audit-logs', label: 'Open audit log' },
      related: ['team-and-clients/roles-and-permissions', 'account/profile-and-security'],
      body: `
<p>${path('Audit log')} records actions in your workspace automatically. Each entry shows the time, the user, the action, the module affected, a description and the network origin.</p>
<p>Filter by date range and by action: Create, Update, Delete, Login, Logout, Settings change or Payment. Open an entry's metadata for full details.</p>
${note('By default only the workspace owner can see the audit log. You can grant access to others through their module permissions.')}
`,
    },
    {
      slug: 'install-the-app',
      title: 'Install the app on your phone or computer',
      description: 'Install the web app on Android, iPhone, Windows or Mac for a full-screen experience, a home-screen icon and push notifications.',
      keywords: ['install', 'app', 'pwa', 'mobile app', 'android', 'iphone', 'desktop app', 'home screen', 'download app'],
      updated: UPDATED,
      related: ['messaging/notifications-and-push'],
      body: `
<p>The platform is a web app you can install. It opens in its own window, has its own icon, and can send push notifications.</p>
<h2>Android, Windows, Mac and Linux (Chrome or Edge)</h2>
<p>Click ${ui('Install app')} at the bottom of the left menu, or the install icon in your browser's address bar, and confirm.</p>
<h2>iPhone and iPad</h2>
${steps([
  'Open the site in Safari.',
  'Tap the Share button.',
  'Choose <strong>Add to Home Screen</strong> and tap Add.',
])}
<p>Open the app from your Home Screen. To get push notifications on iOS 16.4 or later, turn them on from inside the installed app. See ${doc('messaging/notifications-and-push', 'Notifications and push alerts')}.</p>
`,
    },
  ],
};

export const troubleshooting: DocCategorySource = {
  slug: 'troubleshooting',
  title: 'Troubleshooting & FAQ',
  description: 'Answers to common questions and fixes for payment, messaging, PDF and access problems.',
  icon: 'question-circle',
  articles: [
    {
      slug: 'faq',
      title: 'Frequently asked questions',
      description: 'Quick answers about currencies, payments, data security, history, team access, calendars and plans.',
      keywords: ['faq', 'questions', 'help', 'how do i', 'can i', 'support'],
      updated: UPDATED,
      popular: true,
      related: ['troubleshooting/payment-problems', 'troubleshooting/messages-not-delivered'],
      body: `
${qa('Can I invoice in US dollars, euros or another currency?', `<p>Yes. Set a default currency in Settings and change it on any single invoice or quotation. 160 currencies are available. See ${doc('invoicing/currencies-and-tax', 'Currencies and tax')}.</p>`)}
${qa('How do clients pay me?', `<p>Share the invoice's payment link by WhatsApp, SMS or email. The client pays by M-Pesa prompt, paybill or till, or card. The balance updates automatically. See ${doc('invoicing/share-payment-link', 'Share a payment link')}.</p>`)}
${qa('Do I need a subscription to make one invoice?', `<p>No. With ${doc('account/pay-per-document', 'pay-per-document')} you can create a single invoice or quotation and pay only to unlock its PDF.</p>`)}
${qa('Can I record a payment I received in cash or by bank transfer?', `<p>Yes. Use Record payment on the invoice. See ${doc('invoicing/record-a-payment', 'Record a payment')}.</p>`)}
${qa('Can I bill a client automatically every month?', `<p>Yes. Create a recurring contract under Maintenance. See ${doc('recurring-billing/recurring-contracts', 'Recurring contracts')}.</p>`)}
${qa('Can my team work on the same projects and invoices?', `<p>Yes. Add team members, choose what each one can view or manage, and limit them to specific projects if needed. See ${doc('team-and-clients/add-team-members', 'Add team members')}.</p>`)}
${qa('Can I invite someone from another company to one project?', `<p>Yes. Invite them by email from the project's Access &amp; invites tab, as a team member or a comment-only client. See ${doc('projects/invite-team-and-clients', 'Invite your team and clients')}.</p>`)}
${qa('Which calendars does it work with?', `<p>Google Calendar directly, and Apple Calendar, Outlook, Thunderbird and others through your private iCal feed. See ${doc('calendar/sync-google-calendar', 'Google Calendar sync')}.</p>`)}
${qa('Can I see old invoices and quotations?', `<p>Yes. Your full history is kept. Filter the lists by status and date and download any PDF again while your subscription is active.</p>`)}
${qa('What happens to my data if my subscription ends?', `<p>Nothing is deleted. Your workspace becomes read-only until you renew. See ${doc('troubleshooting/read-only-mode', 'Read-only mode')}.</p>`)}
${qa('How is my data kept separate and secure?', `<p>Each organisation has its own isolated workspace. Access is controlled by module and role, traffic is encrypted, passwords are hashed, payment and messaging credentials are encrypted, and actions are recorded in the audit log.</p>`)}
${qa('How do I contact support?', `<p>Email <a href="mailto:support@freestylecodetechnologies.com">support@freestylecodetechnologies.com</a>, or use Contact support at the bottom of the app's left menu.</p>`)}
`,
    },
    {
      slug: 'payment-problems',
      title: 'Fix M-Pesa and card payment problems',
      description: 'What to do when the M-Pesa prompt does not arrive, a paybill payment does not update the invoice, or card payments fail.',
      keywords: ['mpesa not working', 'stk not received', 'no prompt', 'payment not reflecting', 'payment pending', 'c2b not working', 'card declined', 'invalid credentials', 'paybill not updating'],
      updated: UPDATED,
      related: ['payments/connect-mpesa-daraja', 'invoicing/record-a-payment'],
      body: `
<h2>The client did not get the M-Pesa prompt</h2>
<ul>
  <li>Check the phone number is a Safaricom line and entered correctly (for example 2547… or 07…).</li>
  <li>Ask the client to unlock their phone and make sure the SIM toolkit is not busy with another request. Then try again.</li>
  <li>Click ${ui('Test payment credentials')} in Settings to confirm your Daraja keys and passkey are valid, and that the environment (sandbox or production) matches your keys.</li>
</ul>

<h2>The client paid but the invoice did not update</h2>
<ul>
  <li>Wait a minute and use ${ui('Check payment status')} on the payment page. Safaricom sometimes confirms late.</li>
  <li>For paybill or till payments, check the client used the <strong>invoice number</strong> as the account number. They can enter their M-Pesa confirmation code on the payment link and click ${ui('Verify M-Pesa code')}.</li>
  <li>Make sure C2B is enabled and the URLs are registered. See ${doc('payments/connect-mpesa-daraja', 'Connect M-Pesa')}.</li>
  <li>If all else fails, ${doc('invoicing/record-a-payment', 'record the payment manually')} with the M-Pesa code as the reference.</li>
</ul>

<h2>Card payments fail</h2>
<ul>
  <li>Check you are using live keys (not test keys) in production, and test them with ${ui('Test payment credentials')}.</li>
  <li>Card declines come from the client's bank. Ask them to try another card or contact their bank.</li>
</ul>
`,
    },
    {
      slug: 'messages-not-delivered',
      title: 'Emails, WhatsApp or SMS not delivered',
      description: 'Find out why an invoice email, WhatsApp reminder or SMS did not arrive, and how to fix SMTP, Meta template and quota problems.',
      keywords: ['email not received', 'spam', 'whatsapp failed', 'sms failed', 'quota reached', 'delivery failed', 'smtp error', 'meta error', '132000', 'template rejected'],
      updated: UPDATED,
      related: ['messaging/email-delivery', 'messaging/whatsapp', 'messaging/sms'],
      body: `
<p>Start with the <strong>Recent outbound notifications</strong> table at the bottom of ${path('Settings')}. It shows each message's channel, recipient, event and status: <em>Delivered</em>, <em>Read</em>, <em>Delivery failed</em>, <em>Quota reached</em> or <em>Failed</em>.</p>

<h2>Quota reached</h2>
<p>You have used your plan's free platform emails or WhatsApp messages this month. Connect your own SMTP or WhatsApp account for unlimited sending, or wait for next month's allowance.</p>

<h2>Emails</h2>
<ul>
  <li>Ask the client to check their spam or promotions folder.</li>
  <li>With custom SMTP, run ${ui('Test custom SMTP')}. Gmail and Microsoft 365 need an <strong>app password</strong>, not your normal password.</li>
  <li>Make sure the sender address belongs to the domain your SMTP server is allowed to send for.</li>
</ul>

<h2>WhatsApp</h2>
<ul>
  <li>Phone numbers must include the country code, for example 254712345678.</li>
  <li>With your own number, check the template is approved and its name and language code match exactly. Error #132000 means the template variables do not match. See ${doc('messaging/whatsapp', 'WhatsApp messages')}.</li>
  <li>Check the webhook shows <em>Webhook Verified</em>.</li>
</ul>

<h2>SMS</h2>
<ul>
  <li>Run ${ui('Test SMS')} on the SMS settings page.</li>
  <li>With platform SMS, check you have accepted the current price and have not reached the unbilled charges cap.</li>
</ul>
`,
    },
    {
      slug: 'read-only-mode',
      title: 'Why can\'t I download PDFs or create invoices? (read-only mode)',
      description: 'Your workspace becomes read-only when a subscription expires or is cancelled. Here is what still works and how to restore full access.',
      keywords: ['read only', 'cannot download', 'cannot print', 'locked', 'expired', 'subscription ended', 'renew', 'pdf blocked', 'unlock required'],
      updated: UPDATED,
      related: ['account/subscription-and-plans', 'account/pay-per-document'],
      body: `
<p>When a subscription expires or is cancelled, a banner appears at the top of every page and the workspace becomes read-only.</p>
${table(
  ['Still works', 'Paused until you renew'],
  [
    ['Viewing all your records', 'Creating invoices, quotations and expenses'],
    ['Clients paying existing payment links', 'Downloading and printing PDFs'],
    ['Signing in, settings and subscription', 'Editing archived invoices and quotations'],
  ]
)}
<h2>Restore full access</h2>
<p>Go to ${path('Subscription')} and click ${ui('Renew now')}. Access returns as soon as the payment is confirmed. Nothing is lost while you are read-only.</p>
<p>Need just one document? Use ${ui('New single invoice')} or ${ui('New Single Quotation')} on the banner to create and unlock it with ${doc('account/pay-per-document', 'pay-per-document')}.</p>
<h2>“Unlock required” on a document</h2>
<p>On pay-per-document workspaces, each invoice and quotation is unlocked separately. Click ${ui('Pay KES … &amp; Download PDF')}.</p>
`,
    },
  ],
};
