import { DocCategorySource } from '../types';
import { ui, path, steps, tip, note, warn, table, doc } from '../helpers';

const UPDATED = '2026-12-14';

export const invoicing: DocCategorySource = {
  slug: 'invoicing',
  title: 'Invoicing',
  description: 'Create invoices, share payment links, record payments, send receipts and reminders, and keep every invoice on brand and tax compliant.',
  icon: 'receipt',
  articles: [
    {
      slug: 'create-an-invoice',
      title: 'Create an invoice',
      description: 'Step-by-step: create an invoice for a saved or new client, add line items, choose currency and tax, and link it to a project.',
      keywords: ['new invoice', 'make invoice', 'bill client', 'invoice generator', 'line items', 'due date', 'create bill', 'invoice pdf'],
      updated: UPDATED,
      popular: true,
      appLink: { href: '/invoices/new', label: 'New invoice' },
      related: ['invoicing/share-payment-link', 'invoicing/templates-and-branding', 'invoicing/currencies-and-tax'],
      body: `
<p>You can create an invoice from ${path('Invoices', 'New invoice')}, from the ${ui('New invoice')} button on the dashboard, or from the <strong>Billing</strong> tab of a project.</p>

<h2>Steps</h2>
${steps([
  `Open ${path('Invoices')} and click ${ui('New invoice')}.`,
  `<strong>Project (optional):</strong> pick a project to link the invoice to it, leave it as ${ui('Standalone (no project required)')}, or create one on the spot with ${ui('+ Quick Project')}.`,
  `<strong>Client:</strong> choose ${ui('Saved client')} and select from your directory, or choose ${ui('Quick / new client')} and type the name, phone, email, address and tax ID. Tick ${ui('Also save this client to my Clients directory for reuse')} to keep them.`,
  `Enter an <strong>invoice subject</strong> (for example “Network installation and configuration”), the <strong>currency</strong> and the <strong>due date</strong>.`,
  `Under ${ui('Line items')}, describe each item, then enter quantity and unit price. Click ${ui('Add item')} for more lines. The estimated total updates as you type.`,
  `Add <strong>notes to client</strong> (for example bank or M-Pesa instructions) and <strong>payment terms</strong>.`,
  'Save. The invoice opens with its own number, ready to download, print or share.',
])}
${note('The invoice number is generated automatically from your prefix and cannot be edited. Everything else on the invoice can be changed later with <span class="doc-ui">Edit</span>.')}

<h2>After you save</h2>
<p>From the invoice page you can:</p>
<ul>
  <li>Change the <strong>template, colour and tax mode</strong> using the bar above the preview, then click ${ui('Apply')}.</li>
  <li>${ui('Download PDF')} or ${ui('Print')}.</li>
  <li>${ui('Share pay link')} or ${ui('Copy pay link')} so the client can pay online. See ${doc('invoicing/share-payment-link', 'Share a payment link')}.</li>
  <li>${ui('Record payment')} when you are paid by cash, bank transfer or cheque. See ${doc('invoicing/record-a-payment', 'Record a payment')}.</li>
  <li>${ui('Send reminder')} by email, WhatsApp or SMS. See ${doc('invoicing/payment-reminders', 'Payment reminders')}.</li>
</ul>

<h2>Edit or delete an invoice</h2>
<p>Click ${ui('Edit')} on the invoice page, or the pencil icon in the invoice list. If the invoice was converted from a quotation, editing it also updates the source quotation.</p>
<p>To delete an invoice, use the delete icon. Payment records on the invoice are removed and any linked quotation returns to its earlier state.</p>
${warn('Deleting an invoice cannot be undone. If the work was cancelled, consider setting the status to <strong>Cancelled</strong> instead so your history stays complete.')}

<h2>Find an invoice</h2>
<p>The invoice list has a search box (invoice number, client, project or notes), a status filter and a date range. Click ${ui('Clear all filters')} to reset.</p>
`,
    },
    {
      slug: 'share-payment-link',
      title: 'Share an invoice payment link by WhatsApp, SMS or email',
      description: 'Send clients a secure link where they can view the invoice, download the PDF and pay by M-Pesa or card. The balance updates automatically.',
      keywords: ['payment link', 'pay link', 'send invoice', 'whatsapp invoice', 'sms invoice', 'email invoice', 'client portal', 'share', 'copy link'],
      updated: UPDATED,
      popular: true,
      related: ['payments/client-payment-portal', 'invoicing/payment-reminders', 'messaging/whatsapp'],
      body: `
<p>Every invoice has its own private <strong>payment link</strong>. Your client does not need an account: they open the link, review the invoice, download the PDF and pay.</p>

<h2>Share the link from your device</h2>
${steps([
  `Open the invoice and click ${ui('Share pay link')}.`,
  `Check the ${ui('Share message')}. You can copy the message or just the link.`,
  `Choose how to send it: ${ui('WhatsApp')}, ${ui('Email App')}, ${ui('SMS')}, or ${ui('More Apps')} to use your phone's share sheet.`,
  'Your own WhatsApp, email or messaging app opens with the message ready. Pick the contact and send.',
])}
${tip('To paste the link somewhere else, use <span class="doc-ui">Copy pay link</span> on the invoice page, or the link icon in the invoice list.')}

<h2>Let the platform send it for you</h2>
<p>${ui('Direct Dispatch')} sends the invoice from the platform instead of your own phone, using email (with the PDF attached), WhatsApp or SMS. This is the same as ${ui('Send reminder')}; see ${doc('invoicing/payment-reminders', 'Payment reminders')}.</p>

<h2>What happens when the client pays</h2>
<ul>
  <li>An M-Pesa or card payment is confirmed by the provider and added to the invoice.</li>
  <li>The invoice becomes <strong>Partially paid</strong> or <strong>Paid</strong>.</li>
  <li>You get a notification, and a receipt can be sent to the client automatically. See ${doc('invoicing/payment-receipts', 'Payment receipts')}.</li>
</ul>
${note('To accept online payments you need M-Pesa or a card gateway connected in Settings. Without them, the link still shows the invoice, the PDF and your manual payment options. See <a href="/docs/payments/connect-mpesa-daraja">Connect M-Pesa</a>.')}
`,
    },
    {
      slug: 'record-a-payment',
      title: 'Record a cash, bank or cheque payment',
      description: 'Record payments you received outside the payment link, attach proof, and optionally send the client an official receipt.',
      keywords: ['record payment', 'manual payment', 'mark as paid', 'cash', 'bank transfer', 'cheque', 'partial payment', 'deposit', 'proof of payment'],
      updated: UPDATED,
      popular: true,
      related: ['invoicing/invoice-statuses', 'invoicing/payment-receipts', 'expenses-and-accounting/accounting-reports-and-vat'],
      body: `
<p>Online M-Pesa and card payments are recorded automatically. Use <strong>Record payment</strong> for everything else: cash, bank transfers, cheques, or an M-Pesa payment that did not reconcile.</p>

<h2>Steps</h2>
${steps([
  `Open the invoice and click ${ui('Record payment')}.`,
  `Enter the ${ui('Amount received')}. It can be less than the balance for a part payment.`,
  `Set the ${ui('Payment date &amp; time')}.`,
  `Choose the ${ui('Payment method')}: bank wire or transfer, cash, manual M-Pesa (till or paybill), debit or credit card, cheque, or other.`,
  `Add the ${ui('Transaction reference')}, for example an M-Pesa code or bank slip number.`,
  `Optionally attach ${ui('Payment proof')}: a bank slip, M-Pesa screenshot or receipt (PDF or image, up to 15 MB).`,
  `To send a receipt straight away, tick ${ui('Automatically send official receipt to client')} and choose email, WhatsApp or both.`,
  `Click ${ui('Save payment')}.`,
])}
<p>The invoice balance and status update immediately, and the payment appears in the invoice activity and in ${path('Accounting')}.</p>

<h2>Marking an invoice paid without the details</h2>
<p>If you only need to close an invoice, use ${ui('Status')} and choose ${ui('Paid (Clears Remaining Balance)')}. Recording a payment is better, because it keeps the method and reference for your reports.</p>
`,
    },
    {
      slug: 'invoice-statuses',
      title: 'Invoice statuses explained',
      description: 'What Draft, Sent, Unpaid, Partially paid, Paid, Overdue and Cancelled mean, how statuses change automatically, and how to change one yourself.',
      keywords: ['status', 'overdue', 'partially paid', 'unpaid', 'draft', 'cancelled', 'void', 'change status', 'mark sent'],
      updated: UPDATED,
      related: ['invoicing/record-a-payment', 'invoicing/payment-reminders'],
      body: `
${table(
  ['Status', 'Meaning'],
  [
    ['Draft', 'Still being prepared. Not yet sent to the client.'],
    ['Sent', 'Shared with the client and awaiting payment.'],
    ['Unpaid', 'Issued with the full balance outstanding.'],
    ['Partially paid', 'Some money received; a balance remains.'],
    ['Paid', 'Fully settled. The balance is zero.'],
    ['Overdue', 'The due date has passed and a balance remains.'],
    ['Cancelled', 'No longer expected to be paid. Kept for your records.'],
  ]
)}

<h2>Automatic changes</h2>
<ul>
  <li>Payments through the payment link, M-Pesa paybill or till, or ${ui('Record payment')} move the invoice to <strong>Partially paid</strong> or <strong>Paid</strong>.</li>
  <li>Unpaid invoices past their due date are shown as <strong>Overdue</strong>, and due-date reminders can go out each morning if you have turned them on.</li>
</ul>

<h2>Change a status yourself</h2>
${steps([
  `Open the invoice and click ${ui('Status')}.`,
  `Choose the new status.`,
  `If you choose ${ui('Paid (Clears Remaining Balance)')}, you can also send the client a final receipt.`,
  `Click ${ui('Update Status')}.`,
])}
${note('Setting <strong>Paid</strong> clears the remaining balance and logs the settlement. Setting <strong>Unpaid</strong> restores the outstanding balance.')}
`,
    },
    {
      slug: 'payment-receipts',
      title: 'Payment receipts: download, send and automate',
      description: 'Download or send a receipt for each payment, send a final consolidated receipt, and choose what receipts show and when they go out automatically.',
      keywords: ['receipt', 'payment receipt', 'final receipt', 'consolidated receipt', 'send receipt', 'auto receipt', 'receipt template'],
      updated: UPDATED,
      related: ['invoicing/record-a-payment', 'messaging/email-delivery', 'messaging/whatsapp'],
      body: `
<p>Every payment gets its own receipt number. When an invoice is fully paid you can also issue one <strong>final receipt</strong> that lists every instalment.</p>

<h2>Receipt for a single payment</h2>
<p>Open the invoice and scroll to ${ui('Invoice activity, payments &amp; receipts')}. Next to each payment you can ${ui('Download receipt (PDF)')} or ${ui('Send receipt')} by email, WhatsApp or both.</p>

<h2>Final receipt for a fully paid invoice</h2>
<p>When the balance reaches zero, use ${ui('Final receipt (PDF)')} to download it or ${ui('Send final receipt')} to deliver it. In the invoice list, the receipt icon downloads the final receipt directly.</p>

<h2>Send receipts automatically</h2>
${steps([
  `Open ${path('Settings', 'Payment receipts &amp; automatic delivery')}.`,
  `Tick ${ui('Auto-send receipt for every payment received')} for part and full payments, and/or ${ui('Auto-send final consolidated receipt when invoice is fully paid')}.`,
  `Choose the ${ui('Automatic receipt delivery channel')}: email (PDF attached), WhatsApp (PDF link) or both.`,
  'Save your settings.',
])}
${note('WhatsApp delivery only works once WhatsApp is set up. See <a href="/docs/messaging/whatsapp">WhatsApp messages</a>.')}

<h2>Customise what receipts show</h2>
<p>In the same section you can set the <strong>receipt number prefix</strong>, match the invoice template and colour or choose a separate receipt template, and show or hide details such as your logo and tax ID, the client's contact details, payment method and reference, line items, instalment history, balance summary and the <em>Paid</em> stamp. Add a <strong>receipt footer note</strong> for a thank-you message or terms.</p>
`,
    },
    {
      slug: 'payment-reminders',
      title: 'Send payment reminders by email, WhatsApp or SMS',
      description: 'Send an invoice and its payment link to a client from the platform, by email with the PDF, WhatsApp, SMS or a combination.',
      keywords: ['reminder', 'remind client', 'follow up', 'chase payment', 'overdue reminder', 'send invoice email', 'whatsapp reminder', 'sms reminder', 'dunning'],
      updated: UPDATED,
      related: ['invoicing/share-payment-link', 'messaging/email-delivery', 'messaging/sms'],
      body: `
<h2>Send a reminder now</h2>
${steps([
  `Open the invoice and click ${ui('Send reminder')}.`,
  `Choose the ${ui('Delivery channel')}: ${ui('Email only')}, ${ui('WhatsApp only')}, ${ui('Email &amp; WhatsApp')} or ${ui('SMS only')}.`,
  'Check the recipient email and WhatsApp number. They are filled in from the client record.',
  `To add a text message as well, tick ${ui('Also send an SMS with the payment link')}.`,
  `Click ${ui('Send reminder')}.`,
])}
${note('If you use paid platform SMS, you are asked to agree to the charge before each manual SMS. A payment-link reminder is usually 1–2 SMS. With your own SMS gateway, the platform does not charge you.')}

<h2>Automatic reminders</h2>
<p>Due-invoice reminders run every morning. Recurring contracts can also send the payment link by email, WhatsApp and SMS when an invoice is generated or falls due. Turn these on in:</p>
<ul>
  <li>${path('Settings', 'WhatsApp Business API &amp; automated reminders')} for WhatsApp.</li>
  <li>${path('Settings', 'SMS messaging', 'Manage SMS')} for SMS.</li>
  <li>The contract itself in ${path('Maintenance')}. See ${doc('recurring-billing/recurring-contracts', 'Recurring contracts')}.</li>
</ul>

<h2>Where messages come from</h2>
<p>Email and WhatsApp can go through the platform (within your plan's monthly allowance) or your own accounts (no platform limits). See ${doc('messaging/email-delivery', 'Email delivery')} and ${doc('messaging/whatsapp', 'WhatsApp messages')}.</p>
`,
    },
    {
      slug: 'templates-and-branding',
      title: 'Invoice templates, colours and branding',
      description: 'Choose from 8 invoice and quotation templates, set brand colours per document, and control which details print on the PDF.',
      keywords: ['template', 'design', 'layout', 'colour', 'color', 'brand', 'modern', 'corporate', 'classic', 'minimal', 'customize invoice', 'pdf design'],
      updated: UPDATED,
      related: ['getting-started/set-up-your-company-profile', 'invoicing/payment-receipts'],
      body: `
<h2>The eight templates</h2>
${table(
  ['Template', 'Style'],
  [
    ['Modern', 'Standard accent bar. A safe default.'],
    ['Corporate', 'Branded header banner.'],
    ['Classic', 'Framed, formal ledger.'],
    ['Creative', 'Accent stripe down the left edge.'],
    ['Executive', 'Charcoal double border.'],
    ['Compact', 'High-density grid for long item lists.'],
    ['Minimal', 'Light, clean spacing.'],
    ['Bold Banner', 'Full brand-colour header.'],
  ]
)}

<h2>Change the template on one document</h2>
${steps([
  'Open the invoice or quotation.',
  `In the bar above the preview, choose a ${ui('Template')} and a ${ui('Color')}: a preset (Brand orange, Slate, Indigo, Emerald, Teal, Sapphire, Purple, Ruby, Amber) or ${ui('Pick custom color')}.`,
  `Click ${ui('Apply')}. The PDF uses the new design straight away.`,
])}

<h2>Set the default for new documents</h2>
<p>In ${path('Settings', 'Invoicing &amp; document templates')}, choose the ${ui('Default document template')}. Your brand colours are set in ${ui('Logo &amp; brand colors')}.</p>

<h2>Show or hide details</h2>
<p>Use ${path('Settings', 'Document display fields')} to choose which company, client, payment and tax details print. See ${doc('getting-started/set-up-your-company-profile', 'Set up your company profile')}.</p>
`,
    },
    {
      slug: 'currencies-and-tax',
      title: 'Currencies, VAT and tax-inclusive pricing',
      description: 'Invoice in any of 160 currencies, choose 16% VAT, exempt or non-VAT, and switch between tax-exclusive and tax-inclusive pricing.',
      keywords: ['currency', 'usd', 'eur', 'gbp', 'kes', 'multi currency', 'vat', '16%', 'tax inclusive', 'tax exclusive', 'exempt', 'zero rated', 'non-vat'],
      updated: UPDATED,
      related: ['invoicing/kra-etims', 'expenses-and-accounting/accounting-reports-and-vat'],
      body: `
<h2>Currencies</h2>
<p>Choose a <strong>default currency</strong> in ${path('Settings')}. On any invoice or quotation you can pick a different one from the currency list, which covers 160 world currencies, each shown with its own symbol and formatting. Start typing a code or name (for example “euro” or “GBP”) to find it quickly.</p>

<h2>Tax classification</h2>
${table(
  ['Option', 'Use it when'],
  [
    ['16% VAT', 'The supply is VAT-able at the standard rate.'],
    ['Exempt (0%)', 'The supply is VAT exempt. It is reported separately in Accounting.'],
    ['Non-VAT (0%)', 'Your business is not VAT registered, or the amount is a pass-through.'],
  ]
)}

<h2>Pricing mode</h2>
<ul>
  <li><strong>Tax exclusive</strong>: prices you enter are before VAT; VAT is added on top.</li>
  <li><strong>Tax inclusive</strong>: prices you enter already include VAT; the VAT part is worked out from them.</li>
</ul>

<h2>Change tax on a document</h2>
<p>Open the invoice or quotation, choose the ${ui('Tax')} classification and pricing mode in the bar above the preview, and click ${ui('Apply')}. Totals are recalculated immediately.</p>
${tip('Tick <span class="doc-ui">VAT registered</span> in Settings so new line items default to 16% VAT.')}
`,
    },
    {
      slug: 'kra-etims',
      title: 'Connect KRA eTIMS',
      description: 'Send invoices to KRA eTIMS automatically so each one carries its control unit signature and verification QR code.',
      keywords: ['etims', 'kra', 'tims', 'tax invoice', 'qr code', 'oscu', 'kenya revenue authority', 'signature', 'cu invoice'],
      updated: UPDATED,
      appLink: { href: '/settings', label: 'Open settings' },
      related: ['invoicing/currencies-and-tax', 'getting-started/set-up-your-company-profile'],
      body: `
<p>With eTIMS connected, each new invoice is sent to KRA. Once accepted, it carries the CU invoice number, signature and a QR code that anyone can scan to verify it.</p>

<h2>Before you start</h2>
<ul>
  <li>Your <strong>Tax ID</strong> in Settings must be your KRA PIN.</li>
  <li>Register an <strong>OSCU device</strong> on the KRA eTIMS portal to get your <strong>branch ID</strong> and <strong>device serial number</strong>.</li>
  <li>Only the workspace admin can connect or change eTIMS.</li>
</ul>

<h2>Connect</h2>
${steps([
  `Open ${path('Settings', 'KRA eTIMS')}.`,
  `Choose the ${ui('Environment')}: ${ui('Sandbox (testing)')} first, then ${ui('Production')}.`,
  'Enter your branch ID and device serial number.',
  `Pick the ${ui('Item classification code')} that best describes what you invoice for.`,
  `Click ${ui('Validate and activate')}.`,
])}
<p>The status changes to <em>Connected</em> once KRA validates the device. Invoices created before that carry no verification block.</p>

<h2>If a submission fails</h2>
<p>Submissions are retried in the background every few minutes. An invoice that still failed shows the error on its page, with a button to retry. Check that your PIN, branch and device details are correct.</p>
`,
    },
  ],
};
