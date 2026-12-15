import { DocCategorySource } from '../types';
import { ui, path, steps, tip, note, warn, table, doc } from '../helpers';

const UPDATED = '2026-12-14';

export const quotations: DocCategorySource = {
  slug: 'quotations',
  title: 'Quotations',
  description: 'Prepare branded quotations and estimates with validity dates, then convert accepted quotes into invoices in one step.',
  icon: 'file-alt',
  articles: [
    {
      slug: 'create-a-quotation',
      title: 'Create a quotation or estimate',
      description: 'Create a branded quotation with line items, validity date, terms and conditions, in any currency, linked to a client and project.',
      keywords: ['quote', 'quotation', 'estimate', 'proposal', 'new quote', 'quote maker', 'valid until', 'terms and conditions'],
      updated: UPDATED,
      popular: true,
      appLink: { href: '/quotations/new', label: 'New quotation' },
      related: ['quotations/convert-quotation-to-invoice', 'invoicing/templates-and-branding', 'invoicing/currencies-and-tax'],
      body: `
${steps([
  `Open ${path('Quotations')} and click ${ui('New quotation')}, or use ${ui('New quote')} on a project's <strong>Billing</strong> tab.`,
  'Choose an optional project, and a saved client or type a new client\'s details.',
  `Enter the ${ui('Quotation subject')}, for example “Website redesign and maintenance proposal”.`,
  `Set ${ui('Valid until')}: the date the price stops being valid.`,
  `Add your ${ui('Quotation line items')}: scope description, quantity and unit price.`,
  `Add ${ui('Additional client notes')} (delivery schedule, assumptions) and your ${ui('Terms &amp; conditions')}.`,
  'Save. Download the PDF, print it, or share it with your client.',
])}

<h2>Add project costs to the quote</h2>
<p>When you choose a project, a ${ui('Project costs to quote')} panel lists that project's expenses marked <em>Include in quotation</em>. Each cost is priced net of VAT plus the markup set on it, in your workspace currency. Click ${ui('Add to quote')} to add a cost as a line item. See ${doc('expenses-and-accounting/record-expenses', 'Record expenses')}.</p>

<h2>Adjust design and tax</h2>
<p>On the quotation page you can change the template, colour, tax classification and pricing mode, then click ${ui('Apply')}. See ${doc('invoicing/templates-and-branding', 'Templates and branding')} and ${doc('invoicing/currencies-and-tax', 'Currencies and tax')}.</p>

<h2>Delete a quotation</h2>
<p>Use the delete button on the quotation. If it has already been converted, delete the invoice first.</p>
`,
    },
    {
      slug: 'convert-quotation-to-invoice',
      title: 'Convert a quotation into an invoice',
      description: 'Turn an accepted quotation into an invoice in one click. Line items, client, project and tax carry over, and the two stay linked.',
      keywords: ['convert quote', 'quote to invoice', 'accepted quotation', 'approved quote', 'invoice from quotation'],
      updated: UPDATED,
      popular: true,
      related: ['quotations/create-a-quotation', 'invoicing/share-payment-link'],
      body: `
${steps([
  'Open the accepted quotation.',
  `Click ${ui('Convert to invoice')}.`,
  'A new invoice is created with the same client, project, line items, currency and tax settings. The quotation is marked <strong>Converted</strong>.',
  `Use ${ui('View invoice')} to open it, set the due date if needed, and share the payment link.`,
])}

<h2>How the two stay linked</h2>
<ul>
  <li>The invoice activity shows <em>Converted from Quotation #…</em>, and the quotation shows a link to the invoice.</li>
  <li>Editing the invoice also updates the source quotation, so the two always agree.</li>
  <li>Deleting the invoice returns the quotation to its earlier state, so you can convert it again.</li>
</ul>
`,
    },
  ],
};

export const payments: DocCategorySource = {
  slug: 'payments',
  title: 'Getting paid',
  description: 'Connect M-Pesa Daraja and card gateways, list your bank and till details on documents, and understand what clients see when they pay.',
  icon: 'money-bill',
  articles: [
    {
      slug: 'connect-mpesa-daraja',
      title: 'Connect M-Pesa (Daraja STK push and C2B)',
      description: 'Connect your Safaricom Daraja app so clients get an M-Pesa PIN prompt, and paybill or till payments are matched to invoices automatically.',
      keywords: ['mpesa', 'm-pesa', 'daraja', 'stk push', 'lipa na mpesa', 'paybill', 'till', 'buy goods', 'c2b', 'safaricom', 'consumer key', 'passkey', 'shortcode'],
      updated: UPDATED,
      popular: true,
      appLink: { href: '/settings', label: 'Open settings' },
      related: ['payments/client-payment-portal', 'troubleshooting/payment-problems', 'payments/payment-options-on-documents'],
      body: `
<p>There are two ways clients can pay you by M-Pesa:</p>
<ul>
  <li><strong>STK push</strong>: the client enters their phone number on the payment link and gets a PIN prompt on their phone.</li>
  <li><strong>C2B</strong>: the client pays your paybill or till from the M-Pesa menu, using the invoice number as the account number. The payment is matched to the invoice automatically.</li>
</ul>

<h2>What you need</h2>
<ul>
  <li>A Safaricom paybill or till number.</li>
  <li>A Daraja app from the Safaricom developer portal, with its <strong>consumer key</strong>, <strong>consumer secret</strong> and <strong>Lipa na M-Pesa online passkey</strong>.</li>
</ul>

<h2>Set up STK push</h2>
${steps([
  `Open ${path('Settings', 'Safaricom M-Pesa Daraja gateway')}.`,
  `Enter your ${ui('Business shortcode / Till')} and choose the ${ui('Shortcode type')}: ${ui('Paybill')} or ${ui('Buy Goods (Till)')}.`,
  `Choose ${ui('Sandbox (Testing Mode)')} while testing, and ${ui('Production (Live Safaricom)')} when you go live.`,
  'Enter the consumer key, consumer secret and online passkey.',
  `Save, then click ${ui('Test payment credentials')} to confirm Safaricom accepts them.`,
])}

<h2>Turn on C2B (automatic paybill and till matching)</h2>
${steps([
  `Tick ${ui('Enable M-Pesa C2B API')}.`,
  'Optionally enter a separate C2B shortcode, key and secret. Leave them blank to reuse your STK credentials.',
  `Choose the ${ui('Default validation response type')}. ${ui('Completed')} (recommended) accepts the payment even if validation cannot be reached.`,
  `Click ${ui('Register C2B URLs with Safaricom')}. If you registered them yourself on the Daraja portal using the URLs shown, tick ${ui('URLs already registered in Safaricom Daraja Portal')} instead.`,
])}
<p>The status badge shows <em>STK push + C2B active</em> once everything is in place.</p>
${tip('If a client paid by paybill but the invoice did not update, they can type their M-Pesa confirmation code on the payment link and click <span class="doc-ui">Verify M-Pesa code</span>.')}
${warn('Keep your consumer secret and passkey private. Only the workspace admin can see or change gateway credentials.')}
`,
    },
    {
      slug: 'card-payments',
      title: 'Accept card payments (Stripe, Paystack or Flutterwave)',
      description: 'Connect a card gateway so clients can pay invoices by debit or credit card from the payment link.',
      keywords: ['card', 'credit card', 'debit card', 'visa', 'mastercard', 'stripe', 'paystack', 'flutterwave', 'online payment', 'gateway'],
      updated: UPDATED,
      appLink: { href: '/settings', label: 'Open settings' },
      related: ['payments/connect-mpesa-daraja', 'payments/client-payment-portal'],
      body: `
${steps([
  `Open ${path('Settings', 'Credit &amp; debit card gateway')}.`,
  `Tick ${ui('Enable online card payments on client checkout links')}.`,
  `Choose a ${ui('Gateway provider')}: Stripe, Paystack or Flutterwave.`,
  'Paste your public (publishable) key and secret key from the provider\'s dashboard.',
  `Save, then click ${ui('Test payment credentials')}.`,
])}
<p>A <strong>Card</strong> tab now appears on your payment links. Card payments are recorded against the invoice once the provider confirms them.</p>
${note('Use your provider\'s test keys first, then switch to live keys. Card fees are charged by your provider, not by the platform.')}
`,
    },
    {
      slug: 'payment-options-on-documents',
      title: 'Show bank, paybill and till details on invoices',
      description: 'List your bank account, bank paybill, M-Pesa till or other payment instructions under “Payment & settlement details” on every document.',
      keywords: ['bank details', 'bank account', 'payment instructions', 'payment details', 'till number', 'paybill number', 'settlement details', 'how to pay'],
      updated: UPDATED,
      related: ['payments/connect-mpesa-daraja', 'getting-started/set-up-your-company-profile'],
      body: `
<p>Payment options are the instructions printed on invoices and quotations so clients know how to pay you, even without a payment link.</p>
${steps([
  `Open ${path('Settings', 'Payment options')}.`,
  `Click ${ui('Add')} and choose a type: ${ui('Bank transfer')}, ${ui('Bank paybill')}, ${ui('M-Pesa till')} or ${ui('Other')}.`,
  'Fill in the details, for example bank name, account name and number, branch and SWIFT code.',
  'Switch on each option you want printed, then save.',
])}
<p>Every option you switch on prints under <strong>Payment &amp; settlement details</strong>. If you connected M-Pesa, your paybill (with the invoice number as account) or till number can be printed too; control this in ${path('Settings', 'Document display fields')}.</p>
`,
    },
    {
      slug: 'client-payment-portal',
      title: 'What your client sees on the payment link',
      description: 'A walkthrough of the client payment page: invoice summary, PDF download, M-Pesa prompt, paybill instructions, card payment and receipts.',
      keywords: ['client view', 'payment page', 'portal', 'how client pays', 'customer payment', 'pay invoice online', 'receipt download'],
      updated: UPDATED,
      related: ['invoicing/share-payment-link', 'payments/connect-mpesa-daraja', 'troubleshooting/payment-problems'],
      body: `
<p>The payment link opens a simple page with your branding. Your client does not need to sign in.</p>

<h2>What is on the page</h2>
<ul>
  <li><strong>Invoice summary</strong>: who it is billed to, due date, project, line items, total, amount paid and balance due.</li>
  <li>${ui('Download invoice (PDF)')}.</li>
  <li><strong>Receipts</strong> for every payment made so far, and the final receipt once the invoice is fully paid.</li>
  <li>A <strong>Pay invoice</strong> panel with the payment methods you have enabled.</li>
</ul>

<h2>Paying by M-Pesa prompt</h2>
${steps([
  'The client enters their Safaricom number and the amount (they can pay part of the balance).',
  `They click ${ui('Send M-Pesa prompt')} and enter their PIN on their phone.`,
  'The page waits for confirmation and updates the balance when Safaricom confirms.',
])}

<h2>Paying by paybill or till</h2>
<p>The ${ui('Paybill / Till')} tab shows the exact steps: business number, account number (the invoice number) and amount. If the payment does not show up, the client can enter the M-Pesa confirmation code and click ${ui('Verify M-Pesa code')}.</p>

<h2>Paying by card</h2>
<p>If a card gateway is connected, the ${ui('Card')} tab takes card details securely through your provider.</p>
`,
    },
  ],
};
