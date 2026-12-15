// Social media copy that accompanies each flyer. Keyed by campaign slug (see campaigns.js).
// Rendered to PDF by build-copy-pdf.js. Keep claims in line with the landing pages.
const URL = 'projects.freestylecodetechnologies.com';

const general = {
  bio: `Quote the job, run the project, get paid. Invoices in any currency, Gantt charts, and payment links your clients open from WhatsApp, SMS or email. 30-day trial on every plan. ${URL}`,
  ctas: [
    'Start your 30-day trial',
    'Create a workspace in a few minutes',
    'Send your first invoice today',
    'Need just one invoice? Pay for that document only',
    'Every feature is in every plan. Try it for 30 days',
  ],
  hashtags: '#PMandERPSaaS #Invoicing #ProjectManagement #SmallBusinessKenya #MPesa #SMEKenya #Freelancers #Contractors #Agencies',
  replies: [
    ['How much does it cost?', `Plans are billed monthly in KES or USD and differ only in team size, active projects and storage. Every feature is in every plan, and each one starts with a 30-day trial. Full pricing: ${URL}/pricing`],
    ['Do I need a subscription for one invoice?', 'No. You can create a single invoice or quotation and pay for that document only. Same templates, colours and currencies as subscribers.'],
    ['Can my clients pay with M-Pesa?', 'Yes. Every invoice has a payment link. Your client opens it and pays by M-Pesa STK Push (a PIN prompt on their phone) or by card, and the invoice balance updates when the payment is confirmed.'],
    ['Can I invoice in dollars?', 'Yes. Set a default currency for your workspace and pick a different one on any invoice or quotation. All 160 active world currencies are available.'],
    ['Is my data safe?', 'Each organisation has its own isolated workspace. Access is controlled per module and per role, traffic is encrypted with TLS, passwords are hashed, and actions are recorded in an audit log.'],
    ['Does it work on my phone?', `Yes. The app works in your phone's browser, and you can install it to your home screen. Your clients open payment links on their phones too.`],
    ['How do I get started?', `Go to ${URL}, create a workspace, upload your logo, pick a template and send your first invoice. It takes a few minutes.`],
  ],
};

const campaigns = {
  'year-end-payment-links': {
    hooks: [
      'Still chasing December payments? Send a link instead.',
      'Your client is on WhatsApp. Your invoice should be too.',
      'Close the year with every invoice paid, not "I\'ll send it Monday."',
    ],
    facebook: `December is when invoices get forgotten. Clients travel, offices close, and "I'll pay after the holidays" turns into February.

Make paying you the easiest thing on their phone. Every invoice you create gets its own payment link. Send it by WhatsApp, SMS or email straight from the invoice page. Your client opens it, sees the line items and pays by M-Pesa STK Push or card. The balance updates itself when the payment is confirmed. No manual reconciling.

Overdue? Send a reminder by email, WhatsApp or both, in one click.

Close 2026 with your books clean. Start a 30-day trial at ${URL}`,
    instagram: `Close 2026 with every invoice paid. ✅

Send each invoice as a payment link on WhatsApp, SMS or email. Your client taps it, pays by M-Pesa or card, and the balance updates itself.

📲 M-Pesa STK Push and card on one page
🔔 Overdue reminders by email or WhatsApp
🧾 Clients download the PDF and receipt from the link

Start your 30-day trial. Link in bio.`,
    linkedin: `The year-end collections problem isn't that clients won't pay. It's that paying you is one more task on a busy December list.

We built payment links to remove that friction. Every invoice gets a link you can send by WhatsApp, SMS or email. The client opens it on their phone, reviews the line items, and pays by M-Pesa or card. When the payment is confirmed, the invoice balance updates automatically, and partial payments are tracked too.

If you run an agency, a contracting business or a consultancy, this is the quickest way to bring December's receivables in before the year closes.

30-day trial on every plan: https://${URL}`,
    x: [
      `Close 2026 with every invoice paid. Send invoices as payment links on WhatsApp, SMS or email. Clients pay by M-Pesa or card, and the balance updates itself. https://${URL} #Invoicing #MPesa`,
      `"I'll pay after the holidays" lasts until February. Send a link they can pay from in 30 seconds instead. https://${URL}`,
    ],
    whatsapp: `🧾 Still waiting on December payments? Send your invoices as payment links: clients pay by M-Pesa or card straight from WhatsApp. Try it free for 30 days 👉 https://${URL}`,
    story: ['Still chasing December payments?', 'Send the invoice as a link 📲', 'They pay by M-Pesa or card ✅', 'Start your 30-day trial 👆'],
    hashtags: '#Invoicing #MPesa #GetPaid #YearEnd #SmallBusinessKenya #CashFlow',
  },

  'new-year-workspace': {
    hooks: [
      'New year, one tab instead of five.',
      'Quotes in Word, invoices in Excel, projects on WhatsApp? Not in 2027.',
      'Run 2027 from one place.',
    ],
    facebook: `New year, new system. 🎯

If last year your quotes lived in Word, your invoices in Excel, your project updates in WhatsApp groups and your expenses in a notebook, 2027 is the year to bring them together.

One workspace for:
• Quotations that convert to invoices in one click
• Invoices with payment links (M-Pesa and card)
• Projects with Gantt charts
• Expenses and VAT tracking
• Your team, with roles and access control
• Calendar sync with Google, Apple and Outlook

Every feature is in every plan. Plans differ only in team size, active projects and storage. Each one starts with a 30-day trial.

Start the year organised: ${URL}`,
    instagram: `Run 2027 from one place. 🗂️

Quotations ➜ invoices ➜ payments ➜ projects ➜ expenses ➜ team. All in one workspace.

✅ 30-day trial on every plan
🌍 Invoice in any of 160 currencies
📚 Full document history from day one

Every feature is in every plan. Link in bio to start.`,
    linkedin: `A new year is the cheapest time to change how your business runs: the books are fresh and the team is planning.

PM & ERP SaaS puts quotations, invoicing, payment collection, project planning, expenses and team access in one workspace. No more re-typing a quote into an invoice, or checking three apps to see if a project is profitable.

Every feature is in every plan, and each plan starts with a 30-day trial, so you can run January on it before deciding.

https://${URL}`,
    x: [
      `Run 2027 from one place: quotes, invoices, payment links, Gantt charts, expenses and your team in one workspace. 30-day trial on every plan. https://${URL}`,
      `New year resolution for your business: stop copying quotes into invoices by hand. https://${URL} #NewYear2027`,
    ],
    whatsapp: `🎉 Happy New Year! Start 2027 organised: quotes, invoices, projects and payments in one workspace. 30-day trial 👉 https://${URL}`,
    story: ['New year. New system.', 'Quotes · Invoices · Projects · Expenses', 'All in one workspace', 'Try it free for 30 days 👆'],
    hashtags: '#NewYear2027 #ProjectManagement #Invoicing #SMEKenya #BusinessTools #GetOrganised',
  },

  'gantt-project-planning': {
    hooks: [
      'Can you see your whole project on one screen?',
      'If the deadline slipped, you should know before the client does.',
      'Drag. Drop. Rescheduled.',
    ],
    facebook: `Projects rarely fail all at once. One task slips, the next one starts late, and suddenly handover is two weeks out.

Every project in PM & ERP SaaS gets a Gantt chart built from its tasks and milestones:
• Drag a bar to reschedule it, or drag its edge to change the duration
• Link tasks that depend on each other, with a warning when they overlap
• Milestones and a "today" marker, so slipping work is obvious
• Day, week, month and quarter views

Plan Q1 on one timeline. 30-day trial: ${URL}`,
    instagram: `See the whole project on one timeline. 📊

Drag a bar to reschedule. Stretch it to change the duration. Link tasks that depend on each other.

🗓️ Day, week, month and quarter views
⚠️ A warning when dependent tasks overlap
🔶 Milestones and a today marker

Built for contractors, agencies and anyone who delivers projects. Link in bio.`,
    linkedin: `Most project overruns are visible weeks in advance, if you can see the plan.

Every project in PM & ERP SaaS includes a Gantt chart. Tasks and milestones sit on one timeline; you drag to reschedule, link dependencies, and get a warning when dependent tasks overlap. A today marker shows what is behind at a glance.

Because the project sits next to its quotation, invoices and expenses, the timeline and the money are in the same place.

Try it on your Q1 projects: https://${URL}`,
    x: [
      `Every project gets a Gantt chart. Drag to reschedule, link dependencies, and see a warning when tasks overlap. https://${URL} #ProjectManagement`,
      `If the deadline slipped, you should know before the client does. Gantt charts with a today marker, built in. https://${URL}`,
    ],
    whatsapp: `📊 Plan your projects on one timeline. Gantt charts with drag-to-reschedule and dependency warnings. Try free for 30 days 👉 https://${URL}`,
    story: ['Where is your project, really?', 'One timeline. Every task.', 'Drag to reschedule ↔️', 'Start your 30-day trial 👆'],
    hashtags: '#GanttChart #ProjectManagement #ProjectPlanning #Contractors #Agencies #Construction',
  },

  'quotation-to-invoice': {
    hooks: [
      'The client said yes. Don\'t type it all again.',
      'Quote accepted? It\'s an invoice in one click.',
      'Stop copy-pasting quotes into invoices.',
    ],
    facebook: `The client approved your quote. 🎉 Now comes the boring part: re-typing every line item into an invoice and hoping nothing changes on the way.

In PM & ERP SaaS, an accepted quotation converts into an invoice in one click. Client, line items, tax and currency carry over, and the two documents stay linked.

Your quotations also get:
• A validity date printed on the quote
• The same 8 templates and brand colours as your invoices
• Any of 160 currencies
• A link to the project, so the estimate sits next to the actual costs

Quote faster, invoice faster, get paid faster: ${URL}`,
    instagram: `Quote accepted? It's an invoice in one click. ⚡

Client, line items, tax and currency carry over. Nothing gets typed twice.

📅 Validity date printed on every quote
🎨 Same templates and colours as your invoices
📁 Attach quotes to projects to compare estimate and actual cost

Link in bio to try it free for 30 days.`,
    linkedin: `Re-keying an approved quotation into an invoice is small work, but it's where errors creep in: a missed line, the wrong tax rate, the wrong currency.

In PM & ERP SaaS, accepted quotations convert to invoices in one step. The client, items, tax and currency carry over, and the quote and invoice stay linked. Attach the quote to a project, and once work starts, you can compare the estimate with what the job actually cost.

https://${URL}`,
    x: [
      `Quote accepted? Convert it to an invoice in one click. Client, items, tax and currency carry over. https://${URL} #Quotations`,
      `Stop copy-pasting quotes into invoices. One click, nothing retyped. https://${URL}`,
    ],
    whatsapp: `✍️ Quote accepted? Turn it into an invoice in one click: no retyping. Try it free for 30 days 👉 https://${URL}`,
    story: ['The client said YES 🎉', 'Now retype everything? 😩', 'Nope. One click ➜ invoice', 'Try it free 👆'],
    hashtags: '#Quotations #Invoicing #SmallBusiness #Kenya #Freelancers #Contractors',
  },

  'pay-per-document': {
    hooks: [
      'Need one invoice? Pay for one.',
      'No subscription. Just the invoice.',
      'A professional invoice for a one-off job, without signing up for a plan.',
    ],
    facebook: `Not every business needs a monthly plan. Maybe you're a freelancer with one client this month, or you just need a proper quotation for a single job.

With pay-per-document, you create one invoice or one quotation and pay for that document only. No subscription.

You still get:
• The same 8 templates and brand colours subscribers use
• Any of 160 currencies
• Payment by M-Pesa, then download the PDF or share a link
• The document stays in your history

When you need projects and team features, subscribe later. Your documents come with you.

Create your invoice: ${URL}`,
    instagram: `Need one invoice? Pay for one. 🧾

No subscription. Create a single invoice or quotation, pay for that document only, and download it.

✅ Same templates and colours as subscribers
💳 Pay by M-Pesa, then download the PDF
📚 The document stays in your history

Perfect for freelancers and one-off jobs. Link in bio.`,
    linkedin: `Software subscriptions don't fit every business. A freelancer with one client a month or a contractor quoting a single job shouldn't need a monthly plan to send a professional document.

Pay-per-document lets you create one invoice or one quotation and pay for that document alone, with the same templates, brand colours and currency options as subscribers. If your needs grow, subscribe later; the document stays in your history.

https://${URL}`,
    x: [
      `Need one invoice? Pay for one. No subscription: create a single invoice or quotation, pay by M-Pesa, download the PDF. https://${URL} #Freelancers`,
      `A professional invoice for a one-off job, without a monthly plan. https://${URL}`,
    ],
    whatsapp: `🧾 Need a professional invoice or quotation for one job? Pay for that document only, no subscription 👉 https://${URL}`,
    story: ['Just need ONE invoice?', 'No subscription needed', 'Pay for that document only', 'Create yours now 👆'],
    hashtags: '#Freelancers #Invoice #MPesa #SideHustle #NoSubscription #SmallBusinessKenya',
  },

  'multi-currency-invoicing': {
    hooks: [
      'Your client pays in dollars. Your invoice should say dollars.',
      'Shillings, dollars, euros, naira: 160 currencies, one workspace.',
      'Bill in the currency your client pays in.',
    ],
    facebook: `Working with clients outside Kenya? Or a local client who budgets in USD?

PM & ERP SaaS lets you set a default currency for your workspace and choose a different one on any invoice or quotation. All 160 active world currencies are in the list, from KES and USD to EUR, NGN, ZAR and AED, each with the correct symbol and number formatting.

No more converting in your head or hand-editing a template.

Start invoicing across borders: ${URL}`,
    instagram: `Bill in the currency your client pays in. 🌍

KES · USD · EUR · NGN · ZAR · AED… all 160 active world currencies.

💱 Pick the currency per document
🔣 Correct symbols and number formatting
🏠 Keep your workspace default for everything else

For exporters, agencies and remote freelancers. Link in bio.`,
    linkedin: `Invoicing an international client in your home currency adds a step for them, and a delay for you.

In PM & ERP SaaS, you set a workspace default and override it per invoice or quotation. All 160 active world currencies are supported, each with its own symbol and formatting. Quote a Lagos client in naira, a Dubai client in dirhams and a local client in shillings, all from the same workspace.

https://${URL}`,
    x: [
      `Bill in the currency your client pays in. 160 currencies, correct symbols, set per invoice or quotation. https://${URL} #Invoicing #RemoteWork`,
      `KES for local clients, USD for the US client, EUR for Berlin. One workspace. https://${URL}`,
    ],
    whatsapp: `🌍 Invoice clients in their own currency: KES, USD, EUR and 157 more. Try it free for 30 days 👉 https://${URL}`,
    story: ['Client pays in USD? 💵', 'Invoice in USD.', '160 currencies supported 🌍', 'Start your trial 👆'],
    hashtags: '#Invoicing #RemoteWork #Exporters #AfricanBusiness #Freelancers #GlobalClients',
  },

  'invoice-templates-branding': {
    hooks: [
      'Your invoice is a piece of marketing. Make it look like you.',
      'Eight templates. Your colours on all of them.',
      'Look like a big company on every document you send.',
    ],
    facebook: `Clients judge your business by everything you send them, including the invoice.

PM & ERP SaaS includes eight invoice and quotation templates: Modern, Corporate, Classic, Creative, Executive, Compact, Minimal and Bold Banner. Upload your logo and set your brand colours once, and every document uses them.

You can also:
• Add your tax PIN, bank and M-Pesa details
• Choose which fields show on the document
• Change the template or colour on a single document, including any custom colour

Professional documents from day one: ${URL}`,
    instagram: `Eight templates. Your colours on all of them. 🎨

Modern · Corporate · Classic · Creative · Executive · Compact · Minimal · Bold Banner

🖼️ Upload your logo once
🏦 Add your tax PIN, bank and M-Pesa details
🎯 Change template or colour on a single document

Link in bio to make your first branded invoice.`,
    linkedin: `An invoice is often the last thing a client sees from you on a project, and it should look like the rest of your brand.

PM & ERP SaaS includes eight templates for invoices and quotations. Set your logo and brand colours once and they apply everywhere; override the template or colour on a single document when you need to. Your tax PIN, bank and M-Pesa details print automatically.

https://${URL}`,
    x: [
      `Eight invoice and quotation templates. Your logo and colours on all of them, set once. https://${URL} #Branding`,
      `Your invoice is marketing too. Make it look like your brand. https://${URL}`,
    ],
    whatsapp: `🎨 Branded invoices and quotations: 8 templates, your logo and colours. Try free for 30 days 👉 https://${URL}`,
    story: ['Does your invoice look like your brand?', '8 templates 🎨', 'Your logo. Your colours.', 'Try it free 👆'],
    hashtags: '#Branding #InvoiceTemplates #SmallBusiness #Kenya #Design #Professional',
  },

  'recurring-maintenance': {
    hooks: [
      'You remembered the service visit. Did you remember the invoice?',
      'Retainers that invoice themselves.',
      'Recurring work deserves recurring invoices, without the reminders.',
    ],
    facebook: `If you run IT support, building maintenance, equipment servicing or any retainer business, you know the pattern: the work happens every month, but the invoice depends on someone remembering.

With maintenance contracts in PM & ERP SaaS, you set up monthly, quarterly or yearly retainers and SLAs once. Invoices are raised and sent on schedule, and renewal dates show up on your calendar.

Each invoice still goes out with a payment link, so clients can pay by M-Pesa or card right away.

Turn recurring work into recurring revenue: ${URL}`,
    instagram: `Retainers that invoice themselves. 🔁

Set up monthly, quarterly or yearly maintenance contracts once. Invoices are raised and sent on schedule.

📆 Renewal dates synced to your calendar
🔗 Each invoice goes out with a payment link
🛠️ Built for IT support, facilities and service businesses

Link in bio.`,
    linkedin: `Retainer revenue is the most predictable money a service business earns, until an invoice is forgotten.

PM & ERP SaaS handles maintenance contracts and SLAs on monthly, quarterly or yearly schedules. Invoices are raised and sent automatically, renewal dates sync to your calendar, and each invoice carries a payment link.

For IT service providers, facilities managers and equipment technicians, it means billing happens on time even in your busiest month.

https://${URL}`,
    x: [
      `Retainers that invoice themselves. Monthly, quarterly or yearly maintenance contracts: invoices raised and sent on schedule. https://${URL} #SLA #Retainers`,
      `You did the service visit. The invoice should send itself. https://${URL}`,
    ],
    whatsapp: `🔁 Run retainers or maintenance contracts? Let the invoices go out on schedule automatically. Try free for 30 days 👉 https://${URL}`,
    story: ['Monthly retainer? 🔁', 'Invoice goes out on schedule', 'Every month. Automatically.', 'Start free 👆'],
    hashtags: '#Retainers #SLA #Maintenance #ITServices #RecurringRevenue #FacilitiesManagement',
  },

  'expenses-and-vat': {
    hooks: [
      'Busy isn\'t the same as profitable.',
      'Know what each project actually earned.',
      'The invoice says KSh 1.25M. What did you keep?',
    ],
    facebook: `Revenue tells you how busy you were. Profit tells you whether it was worth it.

PM & ERP SaaS lets you log supplier costs against each project, attach receipts and track claimable input VAT as you go. Each project shows what it earned after costs, and you get profit and loss per project and company-wide.

When VAT returns are due, the numbers are already in one place.

See your real margins: ${URL}`,
    instagram: `Know what each project actually earned. 💰

Log costs against projects, attach receipts, and track claimable input VAT as you go.

🧾 Receipts attached to expenses
📉 Input VAT tracked as you log costs
📊 Profit and loss per project and company-wide

Link in bio.`,
    linkedin: `Many service businesses know their revenue to the shilling but can't say which projects made money.

PM & ERP SaaS links expenses directly to projects. Log a supplier cost, attach the receipt, and the claimable input VAT is tracked automatically. Each project shows revenue, costs and profit side by side, with a company-wide P&L on top.

It's the fastest way to learn which kinds of jobs to take more of, and which to price differently.

https://${URL}`,
    x: [
      `Busy isn't the same as profitable. Log costs against projects, track input VAT, and see profit per job. https://${URL} #VAT #SMEKenya`,
      `Which of your projects actually made money? Find out in one screen. https://${URL}`,
    ],
    whatsapp: `💰 Do you know which projects actually made you money? Track expenses, VAT and profit per project 👉 https://${URL}`,
    story: ['Busy ≠ profitable', 'Track costs per project 🧾', 'See your real margin 📊', 'Try it free 👆'],
    hashtags: '#VAT #Expenses #ProfitAndLoss #Bookkeeping #SMEKenya #KnowYourNumbers',
  },

  'team-collaboration': {
    hooks: [
      'Your technician doesn\'t need to see your bank details.',
      'Bring your team in. Decide what they see.',
      'One workspace, the right access for everyone.',
    ],
    facebook: `Growing businesses hit the same problem: you need your team in the system, but not everyone should see everything.

In PM & ERP SaaS you add team members, give each one a role, and decide whether they see every project or only the ones they're assigned to. Your project manager runs projects, your accountant handles invoices and expenses, and your technician sees only their jobs.

Every document action is recorded in an audit log, so you know who created, edited or sent what.

Bring your team in: ${URL}`,
    instagram: `Bring your team in. Decide what they see. 👥

👔 Give each member a role
🔐 Limit people to the projects they're assigned to
📝 Audit log of who created, edited or sent each document

Seats grow with your plan. Link in bio.`,
    linkedin: `Adding staff to a business system shouldn't mean giving everyone access to everything.

PM & ERP SaaS controls access per module and per role. Project managers, accountants and field staff each see what they need, and you can limit someone to the projects they're assigned to. An audit log records who created, edited or sent each document.

Seats grow with your plan, and every plan starts with a 30-day trial.

https://${URL}`,
    x: [
      `Bring your team in, decide what they see. Roles, project-level access and an audit log in every plan. https://${URL} #Teamwork`,
      `Your technician needs their job list, not your bank details. Role-based access, built in. https://${URL}`,
    ],
    whatsapp: `👥 Add your team, give each one the right access, and see who did what. Try free for 30 days 👉 https://${URL}`,
    story: ['Growing your team? 👥', 'Give each person a role', 'They see only what they need 🔐', 'Start your trial 👆'],
    hashtags: '#Teamwork #ProjectManagement #Agencies #Contractors #Collaboration #GrowingBusiness',
  },

  'calendar-sync': {
    hooks: [
      'Your deadlines should live where your meetings live.',
      'Deadlines and due dates, in your calendar.',
      'Never miss an invoice due date or a service renewal again.',
    ],
    facebook: `You already check your calendar every morning. That's where your deadlines should be.

PM & ERP SaaS sends task deadlines, invoice due dates and maintenance renewals to your calendar:
• Connect Google Calendar directly
• Subscribe from Apple Calendar, Outlook, Thunderbird or Nextcloud with a private feed
• Download any single event as an .ics file

The things that make you money show up next to your meetings.

Connect your calendar: ${URL}`,
    instagram: `Deadlines and due dates, in your calendar. 📅

✅ Task deadlines
🧾 Invoice due dates
🔁 Maintenance renewals

Google Calendar, Apple Calendar, Outlook and more. Link in bio.`,
    linkedin: `A deadline in a project tool you open once a week isn't really a deadline.

PM & ERP SaaS syncs task deadlines, invoice due dates and maintenance renewals to the calendar you already use: Google Calendar directly, or Apple Calendar, Outlook, Thunderbird and Nextcloud via a private subscription feed.

https://${URL}`,
    x: [
      `Task deadlines, invoice due dates and maintenance renewals, synced to Google, Apple or Outlook calendar. https://${URL} #Productivity`,
      `Your deadlines should live where your meetings live. https://${URL}`,
    ],
    whatsapp: `📅 Get task deadlines and invoice due dates straight into your Google, Apple or Outlook calendar 👉 https://${URL}`,
    story: ['Missed a deadline? 😬', 'Sync it to your calendar 📅', 'Google · Apple · Outlook', 'Try it free 👆'],
    hashtags: '#GoogleCalendar #Productivity #ProjectManagement #Deadlines #SmallBusiness #StayOrganised',
  },
};

module.exports = { general, campaigns, URL };
