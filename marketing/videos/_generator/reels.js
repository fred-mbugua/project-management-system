'use strict';

/**
 * Reusable social media vertical reel definitions (1080x1920, 9:16).
 * Add new entries here and run:
 *   node marketing/videos/_generator/render-reel.js <slug>
 */
module.exports = [
  {
    slug: '01_quote-to-paid-workflow',
    title: 'Quote to Paid in One Workspace',
    url: 'projects.freestylecodetechnologies.com',
    ctaHeadline: 'Quote, deliver and get paid in one workspace',
    ctaSub: '30-day free trial · No credit card required',
    ctaButton: 'Start free at projects.freestylecodetechnologies.com',
    scenes: [
      {
        duration: 4.2,
        type: 'hook',
        step: 'PM & ERP SaaS',
        cardLabel: 'Dashboard',
        headline: 'Still quoting in Word and chasing payments on WhatsApp?',
        screenshot: 'dashboard.webp',
        zoomFrom: 1.0,
        zoomTo: 1.045,
        captions: [
          { start: 0.2, end: 2.2, text: 'Still making quotes in Word and Excel?' },
          { start: 2.2, end: 4.1, text: 'Run quotes, projects and payments in one workspace.' },
        ],
      },
      {
        duration: 5.5,
        type: 'feature',
        step: '01 · QUOTATIONS',
        cardLabel: 'Quotations / QT-2026-0109',
        headline: 'Branded PDF quotes in 60 seconds',
        screenshot: 'quotation-detail.webp',
        zoomFrom: 1.0,
        zoomTo: 1.05,
        captions: [
          { start: 0.1, end: 2.8, text: 'Build branded PDF quotations in KES, USD, GBP or 160 currencies.' },
          { start: 2.8, end: 5.4, text: 'Switch across 8 templates with your logo and brand colours.' },
        ],
      },
      {
        duration: 5.0,
        type: 'feature',
        step: '02 · CLIENT EMAILS',
        cardLabel: 'Client email / INV-2026-0217',
        headline: '1-click invoice & automated email',
        screenshot: 'invoice-email.webp',
        isPortraitAsset: true,
        zoomFrom: 1.0,
        zoomTo: 1.03,
        captions: [
          { start: 0.1, end: 2.5, text: 'Client says yes? Convert the quote to an invoice in one click.' },
          { start: 2.5, end: 4.9, text: 'Send branded emails with the PDF attached and a pay button.' },
        ],
      },
      {
        duration: 5.3,
        type: 'feature',
        step: '03 · PAYMENT LINKS',
        cardLabel: 'Payment portal / INV-2026-0218',
        headline: 'Get paid via M-Pesa or Card',
        screenshot: 'payment-portal.webp',
        zoomFrom: 1.0,
        zoomTo: 1.045,
        captions: [
          { start: 0.1, end: 2.7, text: 'Share the payment link by WhatsApp, SMS or email.' },
          { start: 2.7, end: 5.2, text: 'Clients pay by M-Pesa STK Push, Paybill or Card — receipts auto-send.' },
        ],
      },
      {
        duration: 4.5,
        type: 'feature',
        step: '04 · GANTT & ASSETS',
        cardLabel: 'Projects / PRJ-2026-019 / Gantt',
        headline: 'Track tasks, timelines & assets',
        screenshot: 'gantt-chart.webp',
        zoomFrom: 1.0,
        zoomTo: 1.045,
        captions: [
          { start: 0.1, end: 2.3, text: 'Manage timelines on a live Gantt chart with dependencies.' },
          { start: 2.3, end: 4.4, text: 'Track tasks, team roles, project assets and budgets together.' },
        ],
      },
      {
        duration: 4.0,
        type: 'cta',
        step: 'START FREE TODAY',
        headline: 'Quote, deliver and get paid in one workspace',
        subline: '30-day free trial · No credit card required',
        url: 'projects.freestylecodetechnologies.com',
        captions: [
          { start: 0.1, end: 3.8, text: 'Start your 30-day free trial today — no credit card needed.' },
        ],
      },
    ],
    socialCopy: {
      instagramTiktok:
        'Stop making quotes in Word and chasing payments across WhatsApp.\n\n' +
        'With PM & ERP SaaS you can:\n' +
        '• Build branded PDF quotations in 160 currencies (KES, USD, GBP, EUR & more)\n' +
        '• Convert approved quotes to invoices in 1 click\n' +
        '• Share payment links via WhatsApp, SMS or automated email (M-Pesa STK Push, Paybill & Card)\n' +
        '• Track projects on a live Gantt chart alongside team roles and project assets\n\n' +
        'Start your 30-day free trial — no credit card required:\n' +
        'https://projects.freestylecodetechnologies.com/free-quotation-generator\n\n' +
        '#SmallBusinessKenya #FreelanceLife #InvoicingSoftware #QuotationMaker #ProjectManagement #MpesaBusiness #AgencyTools #SaaS',
      facebook:
        'Still building quotations in Word or Excel and retyping them into invoices?\n\n' +
        'Watch how teams quote, deliver and get paid from one workspace — branded PDFs in 8 templates, 160 world currencies, 1-click conversion to invoice, automated client emails, M-Pesa & Card payment links, and interactive project Gantt charts.\n\n' +
        'Try it free for 30 days (no card required): https://projects.freestylecodetechnologies.com/free-quotation-generator',
      twitterX:
        'From branded PDF quotation → 1-click invoice → M-Pesa/Card payment link → project Gantt timeline, all in one workspace.\n\n' +
        'Works in KES, USD, GBP, EUR + 160 currencies. 30-day free trial, no card required:\n' +
        'https://projects.freestylecodetechnologies.com/free-quotation-generator',
    },
  },
];
