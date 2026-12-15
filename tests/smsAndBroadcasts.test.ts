// SMS messaging & email broadcast unit tests (no database, no network)

jest.mock('axios');
import axios from 'axios';
import {
  countSmsSegments,
  normalizeSmsPhone,
  computeSmsCost,
  sanitizeSmsText,
  formatPhoneFor,
  maskPhone,
} from '../src/services/sms/smsText';
import {
  sendViaProvider,
  renderGenericBody,
  assertSafeGatewayUrl,
  missingProviderFields,
} from '../src/services/sms/providers';
import { SmsTemplates } from '../src/services/sms.service';
import {
  sanitizeBroadcastHtml,
  rewriteLinks,
  verifyClick,
  signClick,
  personalize,
  parseBroadcastInput,
  renderBroadcastEmail,
  htmlToText,
} from '../src/services/broadcast.service';
import { resolveSubscriptionInvoiceUsd } from '../src/utils/pricingCurrency';

const mockedAxios = axios as jest.Mocked<typeof axios>;

describe('SMS text helpers', () => {
  it('counts GSM-7 segments (160 single / 153 multipart)', () => {
    expect(countSmsSegments('a'.repeat(160))).toMatchObject({ encoding: 'GSM7', segments: 1 });
    expect(countSmsSegments('a'.repeat(161))).toMatchObject({ encoding: 'GSM7', segments: 2 });
    expect(countSmsSegments('a'.repeat(306)).segments).toBe(2);
    expect(countSmsSegments('a'.repeat(307)).segments).toBe(3);
  });

  it('counts GSM-7 extension characters as two units', () => {
    expect(countSmsSegments('€'.repeat(80))).toMatchObject({ encoding: 'GSM7', units: 160, segments: 1 });
    expect(countSmsSegments('€'.repeat(81)).segments).toBe(2);
  });

  it('switches to UCS-2 for emoji / non-GSM characters (70 / 67)', () => {
    expect(countSmsSegments('Hello 👋')).toMatchObject({ encoding: 'UCS2', segments: 1 });
    expect(countSmsSegments('ж'.repeat(70)).segments).toBe(1);
    expect(countSmsSegments('ж'.repeat(71)).segments).toBe(2);
  });

  it('normalises Kenyan and international phone numbers', () => {
    expect(normalizeSmsPhone('0712 345 678')).toBe('254712345678');
    expect(normalizeSmsPhone('+254712345678')).toBe('254712345678');
    expect(normalizeSmsPhone('712345678')).toBe('254712345678');
    expect(normalizeSmsPhone('0110345678')).toBe('254110345678');
    expect(normalizeSmsPhone('+1 (415) 555-0100')).toBe('14155550100');
    expect(normalizeSmsPhone('123')).toBeNull();
    expect(normalizeSmsPhone('')).toBeNull();
  });

  it('formats and masks phone numbers', () => {
    expect(formatPhoneFor('254712345678', 'E164_PLUS')).toBe('+254712345678');
    expect(formatPhoneFor('254712345678', 'LOCAL')).toBe('0712345678');
    expect(maskPhone('254712345678')).toBe('2547****5678');
  });

  it('prices per segment with the unit price', () => {
    expect(computeSmsCost(1, 1)).toBe(1);
    expect(computeSmsCost(3, 1.5)).toBe(4.5);
    expect(computeSmsCost(0, 1)).toBe(1);
  });

  it('sanitises smart punctuation and WhatsApp bold markers', () => {
    expect(sanitizeSmsText('Invoice *INV-1* is “due” – now…')).toBe('Invoice INV-1 is "due" - now...');
  });

  it('keeps the default invoice reminder within 2 SMS', () => {
    const text = sanitizeSmsText(
      SmsTemplates.invoiceReminder({
        tenantName: 'Acme Digital Solutions Ltd',
        clientName: 'Jane Wanjiku',
        invoiceNumber: 'INV-2026-00123',
        amount: 'KES 125,000.00',
        dueDate: '15 Dec 2026',
        paymentUrl: 'https://app.example.com/pay/0123456789abcdef0123456789abcdef',
      })
    );
    expect(countSmsSegments(text).segments).toBeLessThanOrEqual(2);
    expect(text).toContain('Hi Jane');
  });
});

describe('SMS providers', () => {
  beforeEach(() => jest.resetAllMocks());

  it("reports missing required fields", () => {
    expect(missingProviderFields('AFRICASTALKING', { config: {}, secrets: {} })).toEqual(['Username', 'API key']);
    expect(missingProviderFields('TWILIO', { config: { accountSid: 'AC1' }, secrets: { authToken: 'x' } })).toContain(
      'From number or messaging service SID'
    );
  });

  it("sends via Africa's Talking and reads the message id", async () => {
    mockedAxios.post.mockResolvedValueOnce({
      data: { SMSMessageData: { Recipients: [{ statusCode: 101, status: 'Success', messageId: 'ATXid_1' }] } },
    } as any);
    const res = await sendViaProvider('AFRICASTALKING', { config: { username: 'demo' }, secrets: { apiKey: 'k' } }, '254712345678', 'Hi');
    expect(res).toEqual({ ok: true, messageId: 'ATXid_1' });
    const [url, body, opts] = mockedAxios.post.mock.calls[0] as any[];
    expect(url).toBe('https://api.africastalking.com/version1/messaging');
    expect(body).toContain('to=%2B254712345678');
    expect(opts.headers.apiKey).toBe('k');
  });

  it("treats Africa's Talking rejections as permanent and gateway errors as transient", async () => {
    mockedAxios.post.mockResolvedValueOnce({
      data: { SMSMessageData: { Recipients: [{ statusCode: 403, status: 'InvalidPhoneNumber' }] } },
    } as any);
    const bad = await sendViaProvider('AFRICASTALKING', { config: { username: 'demo' }, secrets: { apiKey: 'k' } }, '254712345678', 'Hi');
    expect(bad).toMatchObject({ ok: false, transient: false });

    mockedAxios.post.mockRejectedValueOnce(Object.assign(new Error('socket hang up'), { isAxiosError: true }));
    const net = await sendViaProvider('AFRICASTALKING', { config: { username: 'demo' }, secrets: { apiKey: 'k' } }, '254712345678', 'Hi');
    expect(net).toMatchObject({ ok: false, transient: true });

    mockedAxios.post.mockRejectedValueOnce(Object.assign(new Error('bad'), { response: { status: 401, data: { message: 'auth' } } }));
    const auth = await sendViaProvider('AFRICASTALKING', { config: { username: 'demo' }, secrets: { apiKey: 'k' } }, '254712345678', 'Hi');
    expect(auth).toMatchObject({ ok: false, transient: false });
  });

  it('accepts the TextSMS "respose-code" spelling', async () => {
    mockedAxios.post.mockResolvedValueOnce({
      data: { responses: [{ 'respose-code': 200, 'response-description': 'Success', messageid: 99 }] },
    } as any);
    const res = await sendViaProvider(
      'TEXTSMS',
      { config: { partnerId: '1', senderId: 'ACME' }, secrets: { apiKey: 'k' } },
      '254712345678',
      'Hi'
    );
    expect(res).toEqual({ ok: true, messageId: '99' });
  });

  it('sends via Texin with the API key in the JSON body', async () => {
    mockedAxios.post.mockResolvedValueOnce({
      data: { success: true, message: 'SMS sent successfully!', message_id: 'API-1768205981', simulation_mode: false },
    } as any);
    const res = await sendViaProvider('TEXIN', { config: { senderId: 'ACME' }, secrets: { apiKey: 'k' } }, '254712345678', 'Hi');
    expect(res).toEqual({ ok: true, messageId: 'API-1768205981' });
    const [url, body] = mockedAxios.post.mock.calls[0] as any[];
    expect(url).toBe('https://sms.texin.co.ke/api/send_sms');
    expect(body).toEqual({ api_key: 'k', recipient: '254712345678', message: 'Hi', sender_id: 'ACME' });
  });

  it('treats Texin simulation mode as a permanent failure', async () => {
    mockedAxios.post.mockResolvedValueOnce({ data: { success: true, message_id: 'x', simulation_mode: true } } as any);
    const res = await sendViaProvider('TEXIN', { config: {}, secrets: { apiKey: 'k' } }, '254712345678', 'Hi');
    expect(res).toMatchObject({ ok: false, transient: false });
  });

  it('sends via Mobile Sasa with a bearer token', async () => {
    mockedAxios.post.mockResolvedValueOnce({ data: { status: true, responseCode: '0200', messageId: 'm1' } } as any);
    const res = await sendViaProvider('MOBILESASA', { config: { senderId: 'ACME' }, secrets: { apiToken: 't' } }, '254712345678', 'Hi');
    expect(res.ok).toBe(true);
    const [url, body, opts] = mockedAxios.post.mock.calls[0] as any[];
    expect(url).toBe('https://api.mobilesasa.com/v1/send/message');
    expect(body).toEqual({ senderID: 'ACME', message: 'Hi', phone: '254712345678' });
    expect(opts.headers.Authorization).toBe('Bearer t');
  });

  it('renders generic gateway JSON templates without string injection', () => {
    const body = renderGenericBody('{"to":"{{to}}","msg":"{{message}}","meta":{"from":"{{sender}}"}}', {
      to: '254712345678',
      message: 'He said "hi"\n',
      sender: 'ACME',
    });
    expect(body).toEqual({ to: '254712345678', msg: 'He said "hi"\n', meta: { from: 'ACME' } });
    expect(() => renderGenericBody('not json', {})).toThrow();
  });

  it('blocks private and non-https gateway URLs', async () => {
    await expect(assertSafeGatewayUrl('http://example.com/send')).rejects.toThrow(/https/);
    await expect(assertSafeGatewayUrl('https://127.0.0.1/send')).rejects.toThrow(/public/);
    await expect(assertSafeGatewayUrl('https://10.0.0.5/send')).rejects.toThrow(/public/);
    await expect(assertSafeGatewayUrl('https://169.254.169.254/latest')).rejects.toThrow(/public/);
    await expect(assertSafeGatewayUrl('https://localhost/send')).rejects.toThrow(/public/);
    await expect(assertSafeGatewayUrl('https://8.8.8.8/send')).resolves.toBeInstanceOf(URL);
  });
});

describe('Email broadcasts', () => {
  it('sanitises editor HTML', () => {
    const html = sanitizeBroadcastHtml(
      '<p onclick="x()">Hi<script>alert(1)</script></p><a href="javascript:alert(1)">x</a><img src="https://x/y.png" onerror="z">'
    );
    expect(html).not.toMatch(/script|onclick|onerror|javascript:/i);
    expect(html).toContain('<img src="https://x/y.png"');
  });

  it('signs tracked links and rejects tampered ones', () => {
    const token = 'a'.repeat(48);
    const out = rewriteLinks('<a href="https://example.com/x?a=1&amp;b=2">go</a>', token);
    expect(out).toContain(`/e/c/${token}?u=`);
    const url = 'https://example.com/x?a=1&b=2';
    expect(verifyClick(token, url, signClick(token, url))).toBe(true);
    expect(verifyClick(token, 'https://evil.example', signClick(token, url))).toBe(false);
    expect(verifyClick(token, url, 'short')).toBe(false);
  });

  it('escapes personalisation values', () => {
    expect(personalize('Hi {{first_name}} of {{ organization }}', { firstName: '<b>x</b>', organization: 'A&B' })).toBe(
      'Hi &lt;b&gt;x&lt;/b&gt; of A&amp;B'
    );
    expect(personalize('Hi {{first_name}}', {})).toBe('Hi there');
  });

  it('always respects unsubscribes for promotional categories', () => {
    const promo = parseBroadcastInput({ subject: 'Sale', category: 'PROMOTION', ignoreUnsubscribes: '1', htmlBody: '<p>x</p>' });
    expect(promo.input?.respectUnsubscribes).toBe(true);
    const notice = parseBroadcastInput({ subject: 'Downtime', category: 'MAINTENANCE', ignoreUnsubscribes: '1', htmlBody: '<p>x</p>' });
    expect(notice.input?.respectUnsubscribes).toBe(false);
    expect(parseBroadcastInput({ subject: '' }).error).toBeTruthy();
    expect(parseBroadcastInput({ subject: 'x', replyTo: 'not-an-email' }).error).toBeTruthy();
  });

  it('renders an email with unsubscribe link, tracking pixel and styled CTA', () => {
    const html = renderBroadcastEmail({
      broadcast: {
        subject: 'News',
        preheader: 'Preview text',
        category: 'CHANGELOG',
        htmlBody: '<p>Hi {{first_name}}</p><p><a href="https://example.com" data-button="1">Open</a></p>',
      },
      recipient: { token: 'b'.repeat(48), firstName: 'Jane', email: 'j@example.com' },
    });
    expect(html).toContain('Hi Jane');
    expect(html).toContain(`/e/u/${'b'.repeat(48)}`);
    expect(html).toContain(`/e/o/${'b'.repeat(48)}.gif`);
    expect(html).toContain('background-color:#4f46e5');
    expect(html).toContain('Preview text');
    expect(htmlToText(html)).toContain('Hi Jane');
  });
});

describe('Subscription invoice USD amount with SMS charges', () => {
  it('adds converted SMS charges on top of a fixed USD plan price', () => {
    expect(resolveSubscriptionInvoiceUsd(2600, { plan_price_usd: 20, sms_charges_amount: 130 }, 130)).toBe(21);
    expect(resolveSubscriptionInvoiceUsd(2600, { plan_price_usd: 20, sms_charges_amount: 0 }, 130)).toBe(20);
    expect(resolveSubscriptionInvoiceUsd(2730, { plan_price_usd: null, sms_charges_amount: 130 }, 130)).toBe(21);
  });
});
