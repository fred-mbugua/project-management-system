// Campaign definitions. Each entry becomes one dated folder in marketing/materials/.
// Folder name: `${date}_${slug}`. The date is the day the promotion starts running.
// Copy is taken from the live landing pages; keep claims in sync with the product.
// Prices are deliberately not printed: they are set in the admin panel and can change.
const { icon } = require('./icons');

const v = {
  paymentLinks: () => `
<div class="v-row">
  <div class="card wa">
    <div class="wa-head"><span class="wa-dot"></span>WhatsApp <span class="muted">· Lakeside Logistics</span></div>
    <div class="bubble">Hi Wanjiru, invoice <b>INV-2026-0142</b> for <b>$7,650.00</b> is ready. You can view and pay it here:
      <span class="lnk">projects.freestylecodetechnologies.com/pay/7f3c…</span><span class="time">09:41 ✓✓</span></div>
  </div>
  <div class="card pay">
    <div class="between"><span class="muted mono">INV-2026-0142</span><span class="pill warn">Unpaid</span></div>
    <div class="big-amt">$7,650.00</div>
    <div class="muted">Due 30 Dec 2026</div>
    <div class="opt sel">${icon('phone')}<div><b>M-Pesa STK Push</b><small>PIN prompt on your phone</small></div><span class="radio on"></span></div>
    <div class="opt">${icon('card')}<div><b>Card</b><small>Visa, Mastercard</small></div><span class="radio"></span></div>
  </div>
</div>`,

  workspace: () => {
    const tiles = [
      ['doc', 'Quotations', 'Convert to invoice in one click'],
      ['link', 'Payment links', 'WhatsApp, SMS or email'],
      ['gantt', 'Gantt charts', 'Every project on a timeline'],
      ['wallet', 'Expenses & VAT', 'Profit per project'],
      ['users', 'Team roles', 'Decide who sees what'],
      ['calendar', 'Calendar sync', 'Google, Apple, Outlook'],
    ];
    return `<div class="v-tiles">${tiles.map(([i, t, d]) => `<div class="card tile"><span class="tile-ic">${icon(i)}</span><b>${t}</b><small>${d}</small></div>`).join('')}</div>`;
  },

  gantt: () => {
    const weeks = ['W03', 'W04', 'W05', 'W06', 'W07', 'W08', 'W09', 'W10'];
    const rows = [
      ['Site survey', 0, 1.5, 'done'],
      ['Design approval', 1, 1.6, 'done', 2.6],
      ['Procurement', 2.2, 2.3, 'active'],
      ['Installation', 3.6, 2.8, ''],
      ['Snag list', 6.2, 1.1, ''],
      ['Handover', null, null, '', 7.6],
    ];
    const pct = (n) => (n / weeks.length) * 100;
    return `<div class="card gantt">
  <div class="between g-top"><b>Office fit-out, Q1 2027</b><span class="seg"><span>Day</span><span class="on">Week</span><span>Month</span></span></div>
  <div class="g-grid">
    <div class="g-head"><span class="g-name muted">Task</span><div class="g-track">${weeks.map((w) => `<span>${w}</span>`).join('')}</div></div>
    ${rows.map(([n, s, w, st, ms]) => `<div class="g-row"><span class="g-name">${n}</span><div class="g-track lines">
      ${s !== null ? `<i class="bar ${st}" style="left:${pct(s)}%;width:${pct(w)}%"></i>` : ''}
      ${ms !== undefined ? `<i class="ms" style="left:${pct(ms)}%"></i>` : ''}</div></div>`).join('')}
    <i class="g-today" style="left:calc(var(--gname) + (100% - var(--gname)) * ${2.9 / weeks.length})"><span>Today</span></i>
  </div>
</div>`;
  },

  quoteToInvoice: () => {
    const items = `<div class="li"><span>Network cabling, 2 floors</span><span>KSh 320,000</span></div>
      <div class="li"><span>Server rack and setup</span><span>KSh 160,000</span></div>`;
    return `<div class="v-row q2i">
  <div class="card doc">
    <div class="doc-band navy"></div>
    <div class="between"><b class="doc-type">QUOTATION</b><span class="pill ok">Accepted</span></div>
    <div class="muted mono">QT-2027-0018 · Amani Clinics</div>${items}
    <div class="li tot"><span>Total</span><span>KSh 480,000</span></div>
  </div>
  <div class="convert"><span class="convert-btn">${icon('arrow')}</span><small>Convert</small></div>
  <div class="card doc">
    <div class="doc-band"></div>
    <div class="between"><b class="doc-type">INVOICE</b><span class="pill info">Sent</span></div>
    <div class="muted mono">INV-2027-0031 · Amani Clinics</div>${items}
    <div class="li tot"><span>Balance due</span><span>KSh 480,000</span></div>
  </div>
</div>`;
  },

  payPerDoc: () => `
<div class="v-stack ppd">
  <div class="card doc wide">
    <div class="doc-band"></div>
    <div class="between"><div><b>Kilima Studio</b><div class="muted">Nairobi, Kenya</div></div><div class="r"><b class="doc-type">INVOICE</b><div class="muted mono">INV-2027-0007</div></div></div>
    <div class="li"><span>Brand identity package</span><span>KSh 85,000</span></div>
    <div class="li"><span>Social media templates</span><span>KSh 30,000</span></div>
    <div class="li tot"><span>Balance due</span><span>KSh 115,000</span></div>
  </div>
  <div class="card badge-card">
    <span class="tile-ic">${icon('receipt')}</span>
    <div><b>Pay for this document only</b><small>No subscription · Download PDF · Share payment link</small></div>
  </div>
</div>`,

  currency: () => {
    const rows = [
      ['KES', 'Kenyan Shilling', 'KSh 985,000.00', true],
      ['USD', 'US Dollar', '$7,650.00'],
      ['EUR', 'Euro', '€7,040.00'],
      ['NGN', 'Nigerian Naira', '₦11,850,000.00'],
      ['ZAR', 'South African Rand', 'R 139,800.00'],
      ['AED', 'UAE Dirham', 'AED 28,100.00'],
    ];
    return `<div class="card cur">
  <div class="between"><b>Invoice currency</b><span class="search">${icon('globe')} Search 160 currencies</span></div>
  ${rows.map(([c, n, a, sel]) => `<div class="cur-row ${sel ? 'sel' : ''}"><span class="code">${c}</span><span class="name">${n}</span><span class="amt mono">${a}</span></div>`).join('')}
</div>`;
  },

  templates: () => {
    const t = [
      ['Modern', '#E8650A', 'band'], ['Corporate', '#1E3A8A', 'side'], ['Classic', '#334155', 'rule'], ['Creative', '#7C3AED', 'blob'],
      ['Executive', '#0F766E', 'band'], ['Compact', '#0369A1', 'rule'], ['Minimal', '#111827', 'none'], ['Bold Banner', '#DC2626', 'banner'],
    ];
    return `<div class="v-stack">
  <div class="v-tpl">${t.map(([n, c, s], i) => `<div class="card tpl ${i === 0 ? 'sel' : ''}" style="--c:${c}"><div class="tpl-doc s-${s}"><i></i><i></i><i></i><i></i></div><small>${n}</small></div>`).join('')}</div>
  <div class="card swatches"><b>Brand colours</b>${['#E8650A', '#1E3A8A', '#0F766E', '#7C3AED', '#DC2626', '#111827'].map((c, i) => `<span class="sw ${i === 0 ? 'on' : ''}" style="background:${c}"></span>`).join('')}</div>
</div>`;
  },

  maintenance: () => {
    const rows = [
      ['Amani Clinics', 'Server & network SLA', 'Monthly', '1 May 2027'],
      ['Lakeside Logistics', 'Fleet app support', 'Monthly', '1 May 2027'],
      ['Baraka Foods', 'Cold room servicing', 'Quarterly', '15 May 2027'],
      ['Riverside Apartments', 'Lift maintenance', 'Yearly', '30 Jun 2027'],
    ];
    return `<div class="card maint">
  <div class="between"><b>${icon('repeat')} Maintenance contracts</b><span class="pill ok">Auto-invoice on</span></div>
  <div class="m-head"><span>Client</span><span>Frequency</span><span>Next invoice</span></div>
  ${rows.map(([c, d, f, n]) => `<div class="m-row"><span><b>${c}</b><small>${d}</small></span><span><i class="freq">${f}</i></span><span class="mono">${n}</span></div>`).join('')}
</div>`;
  },

  expenses: () => `
<div class="card pnl">
  <div class="between"><div><b>Riverside Apartments fit-out</b><div class="muted">Project profit &amp; loss</div></div><span class="pill ok">40.6% margin</span></div>
  <div class="pnl-bar"><i class="exp" style="width:59.4%"></i><i class="prof" style="width:40.6%"></i></div>
  <div class="pnl-grid">
    <div><small>Revenue</small><b class="mono">KSh 1,250,000</b></div>
    <div><small>Expenses</small><b class="mono">KSh 742,000</b></div>
    <div><small>Input VAT claimable</small><b class="mono">KSh 102,345</b></div>
    <div class="hl"><small>Profit</small><b class="mono">KSh 508,000</b></div>
  </div>
  <div class="exp-list">
    <div class="li">${icon('receipt')}<span>Gypsum boards and fittings</span><span class="mono">KSh 286,000</span></div>
    <div class="li">${icon('receipt')}<span>Electrical sub-contractor</span><span class="mono">KSh 310,000</span></div>
    <div class="li">${icon('receipt')}<span>Transport and delivery</span><span class="mono">KSh 46,000</span></div>
  </div>
</div>`,

  team: () => {
    const rows = [
      ['WK', 'Wanjiru Kamau', 'Admin', 'All projects', '#E8650A'],
      ['OO', 'Otieno Odhiambo', 'Project manager', 'All projects', '#1E3A8A'],
      ['AN', 'Achieng Njeri', 'Accountant', 'Invoices & expenses', '#0F766E'],
      ['BM', 'Brian Mutua', 'Technician', 'Assigned projects only', '#7C3AED'],
    ];
    return `<div class="card team">
  <div class="between"><b>${icon('users')} Team members</b><span class="pill info">4 of 5 seats</span></div>
  ${rows.map(([i, n, r, a, c]) => `<div class="t-row"><span class="av" style="background:${c}">${i}</span><span><b>${n}</b><small>${r}</small></span><span class="access">${icon('shield')}${a}</span></div>`).join('')}
</div>`;
  },

  calendar: () => {
    // May 2027 starts on a Saturday; Monday-first grid.
    const ev = { 3: ['inv', 'INV due'], 7: ['task', 'Design sign-off'], 12: ['mnt', 'Lift service'], 14: ['inv', 'INV due'], 18: ['task', 'Go live'], 21: ['mnt', 'SLA renewal'], 26: ['task', 'Handover'], 31: ['inv', 'INV due'] };
    let cells = '';
    for (let i = 0; i < 5; i++) cells += '<div class="cd out"></div>';
    for (let d = 1; d <= 31; d++) {
      const e = ev[d];
      cells += `<div class="cd ${d === 18 ? 'today' : ''}"><span>${d}</span>${e ? `<i class="ev ${e[0]}">${e[1]}</i>` : ''}</div>`;
    }
    for (let i = 0; i < 6; i++) cells += '<div class="cd out"></div>';
    return `<div class="v-stack">
  <div class="card cal">
    <div class="between"><b>May 2027</b><span class="legend"><i class="ev task">Task</i><i class="ev inv">Invoice</i><i class="ev mnt">Maintenance</i></span></div>
    <div class="cal-grid">${['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => `<div class="dh">${d}</div>`).join('')}${cells}</div>
  </div>
  <div class="sync-row"><span class="card chip">Google Calendar</span><span class="card chip">Apple Calendar</span><span class="card chip">Outlook</span></div>
</div>`;
  },
};

module.exports = [
  {
    date: '2026-12-15', slug: 'year-end-payment-links', theme: 'dark', visual: v.paymentLinks,
    period: '15 Dec 2026 – 4 Jan 2027',
    eyebrow: 'Year-end collections',
    headline: 'Close 2026 with every invoice *paid.*',
    sub: 'Send each invoice as a payment link on WhatsApp, SMS or email. Clients pay by M-Pesa or card, and the balance updates itself.',
    points: ['M-Pesa STK Push and card on one payment page', 'Overdue reminders by email or WhatsApp', 'Clients download the PDF and receipt from the link'],
    cta: 'Start your 30-day trial',
    tags: '#Invoicing #MPesa #SmallBusinessKenya #GetPaid #YearEnd',
  },
  {
    date: '2027-01-05', slug: 'new-year-workspace', theme: 'light', visual: v.workspace,
    period: '5 Jan – 18 Jan 2027',
    eyebrow: 'New year, one workspace',
    headline: 'Run 2027 from *one place.*',
    sub: 'Quotations, invoices, projects, expenses and your team in one workspace. Every feature is in every plan.',
    points: ['30-day trial on every plan', 'Invoice in any of 160 currencies', 'Full document history from day one'],
    cta: 'Start your 30-day trial',
    tags: '#NewYear2027 #ProjectManagement #Invoicing #SMEKenya #BusinessTools',
  },
  {
    date: '2027-01-19', slug: 'gantt-project-planning', theme: 'dark', visual: v.gantt,
    period: '19 Jan – 1 Feb 2027',
    eyebrow: 'Project planning',
    headline: 'See the whole project on *one timeline.*',
    sub: 'Every project gets a Gantt chart. Drag a bar to reschedule, stretch it to change the duration, and link tasks that depend on each other.',
    points: ['Day, week, month and quarter views', 'A warning when dependent tasks overlap', 'Milestones and a today marker'],
    cta: 'Start your 30-day trial',
    tags: '#GanttChart #ProjectManagement #ProjectPlanning #Contractors #Agencies',
  },
  {
    date: '2027-02-02', slug: 'quotation-to-invoice', theme: 'light', visual: v.quoteToInvoice,
    period: '2 Feb – 15 Feb 2027',
    eyebrow: 'Quotations',
    headline: 'Quote accepted? It\'s an *invoice* in one click.',
    sub: 'Convert an accepted quotation into an invoice. Client, line items, tax and currency carry over, so nothing gets typed twice.',
    points: ['Validity date printed on every quote', 'Same templates and colours as your invoices', 'Attach quotes to projects to compare estimate and actual cost'],
    cta: 'Start your 30-day trial',
    tags: '#Quotations #Invoicing #SmallBusiness #Kenya #Freelancers',
  },
  {
    date: '2027-02-16', slug: 'pay-per-document', theme: 'dark', visual: v.payPerDoc,
    period: '16 Feb – 1 Mar 2027',
    eyebrow: 'No subscription needed',
    headline: 'Need one invoice? *Pay for one.*',
    sub: 'Create a single invoice or quotation and pay for that document only. Same templates, colours and currencies as subscribers.',
    points: ['Pay by M-Pesa, then download the PDF', 'The document stays in your history', 'Subscribe later if you need projects and team features'],
    cta: 'Create your invoice',
    tags: '#Freelancers #Invoice #MPesa #SideHustle #NoSubscription',
  },
  {
    date: '2027-03-02', slug: 'multi-currency-invoicing', theme: 'light', visual: v.currency,
    period: '2 Mar – 15 Mar 2027',
    eyebrow: 'Multi-currency',
    headline: 'Bill in the currency your *client pays in.*',
    sub: 'Set a workspace default, then pick another currency on any invoice or quotation. All 160 active world currencies, each with the right symbol.',
    points: ['Shillings, dollars, euros, naira, rand, dirhams', 'Correct symbols and number formatting', 'Choose the currency per document'],
    cta: 'Start your 30-day trial',
    tags: '#Invoicing #RemoteWork #Exporters #AfricanBusiness #Freelancers',
  },
  {
    date: '2027-03-16', slug: 'invoice-templates-branding', theme: 'dark', visual: v.templates,
    period: '16 Mar – 5 Apr 2027',
    eyebrow: 'Templates & branding',
    headline: 'Eight templates. *Your colours* on all of them.',
    sub: 'Upload your logo and set your brand colours once. Every invoice and quotation uses them.',
    points: ['Add your tax PIN, bank and M-Pesa details', 'Choose which fields show on the document', 'Change template or colour on a single document'],
    cta: 'Start your 30-day trial',
    tags: '#Branding #InvoiceTemplates #SmallBusiness #Kenya #Design',
  },
  {
    date: '2027-04-06', slug: 'recurring-maintenance', theme: 'light', visual: v.maintenance,
    period: '6 Apr – 19 Apr 2027',
    eyebrow: 'Retainers & SLAs',
    headline: 'Retainers that *invoice themselves.*',
    sub: 'Set up monthly, quarterly or yearly maintenance contracts. Invoices are raised and sent on schedule.',
    points: ['Monthly, quarterly or yearly schedules', 'Renewal dates synced to your calendar', 'Each invoice goes out with a payment link'],
    cta: 'Start your 30-day trial',
    tags: '#Retainers #SLA #Maintenance #ITServices #RecurringRevenue',
  },
  {
    date: '2027-04-20', slug: 'expenses-and-vat', theme: 'dark', visual: v.expenses,
    period: '20 Apr – 3 May 2027',
    eyebrow: 'Expenses & VAT',
    headline: 'Know what each project *actually earned.*',
    sub: 'Log supplier costs against projects, track claimable input VAT, and see the profit on every job.',
    points: ['Attach receipts to expenses', 'Input VAT tracked as you log costs', 'Profit and loss per project and company-wide'],
    cta: 'Start your 30-day trial',
    tags: '#VAT #Expenses #ProfitAndLoss #Bookkeeping #SMEKenya',
  },
  {
    date: '2027-05-04', slug: 'team-collaboration', theme: 'light', visual: v.team,
    period: '4 May – 17 May 2027',
    eyebrow: 'Team collaboration',
    headline: 'Bring your team in. *Decide what they see.*',
    sub: 'Add team members, give each a role, and limit them to the projects they are assigned to.',
    points: ['Access controlled per module and per role', 'Audit log of who created, edited or sent each document', 'Seats grow with your plan'],
    cta: 'Start your 30-day trial',
    tags: '#Teamwork #ProjectManagement #Agencies #Contractors #Collaboration',
  },
  {
    date: '2027-05-18', slug: 'calendar-sync', theme: 'dark', visual: v.calendar,
    period: '18 May – 31 May 2027',
    eyebrow: 'Calendar sync',
    headline: 'Deadlines and due dates, *in your calendar.*',
    sub: 'Task deadlines, invoice due dates and maintenance renewals go to Google Calendar, or subscribe from Apple Calendar or Outlook.',
    points: ['Direct Google Calendar connection', 'Private feed for Apple Calendar, Outlook and Nextcloud', 'Download any single event as .ics'],
    cta: 'Start your 30-day trial',
    tags: '#GoogleCalendar #Productivity #ProjectManagement #Deadlines #SmallBusiness',
  },
];
