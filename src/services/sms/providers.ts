// ══════════════════════════════════════════════════════════════════════
// SMS Provider Adapters
// One adapter per gateway. Each adapter turns (credentials, to, text) into
// a single HTTP call and classifies failures as transient (safe to retry
// later) or permanent (bad number, bad credentials, no credit).
//
//  - AFRICASTALKING  Africa's Talking (Kenya & Africa)
//  - TEXIN           Texin SMS (sms.texin.co.ke)
//  - TEXTSMS         TextSMS Kenya (sms.textsms.co.ke)
//  - MOBILESASA      Mobile Sasa (Kenya)
//  - TWILIO          Twilio Programmable Messaging (global)
//  - GENERIC_HTTP    Any HTTP SMS gateway, described by URL + JSON body template
// ══════════════════════════════════════════════════════════════════════

import axios, { AxiosError, AxiosRequestConfig } from 'axios';
import dns from 'dns/promises';
import net from 'net';
import { formatPhoneFor, PhoneFormat } from './smsText';

export type SmsProviderKey = 'AFRICASTALKING' | 'TEXIN' | 'TEXTSMS' | 'MOBILESASA' | 'TWILIO' | 'GENERIC_HTTP';

export const SMS_PROVIDER_KEYS: SmsProviderKey[] = ['AFRICASTALKING', 'TEXIN', 'TEXTSMS', 'MOBILESASA', 'TWILIO', 'GENERIC_HTTP'];

export interface ProviderField {
  key: string;
  label: string;
  secret?: boolean;
  required?: boolean;
  type?: 'text' | 'select' | 'textarea' | 'url';
  options?: Array<{ value: string; label: string }>;
  placeholder?: string;
  hint?: string;
  defaultValue?: string;
}

export interface ProviderDefinition {
  key: SmsProviderKey;
  name: string;
  region: string;
  description: string;
  docsUrl?: string;
  fields: ProviderField[];
  /** Whether the adapter can verify credentials without sending an SMS. */
  canVerifyWithoutSending: boolean;
}

export const SMS_PROVIDERS: Record<SmsProviderKey, ProviderDefinition> = {
  AFRICASTALKING: {
    key: 'AFRICASTALKING',
    name: "Africa's Talking",
    region: 'Kenya & Africa',
    description: 'Bulk SMS across Safaricom, Airtel and Telkom plus 20+ African networks.',
    docsUrl: 'https://developers.africastalking.com/docs/sms/sending',
    canVerifyWithoutSending: true,
    fields: [
      { key: 'username', label: 'Username', required: true, placeholder: 'e.g. myapp (use "sandbox" for testing)' },
      { key: 'apiKey', label: 'API key', secret: true, required: true },
      { key: 'senderId', label: 'Sender ID / shortcode', placeholder: 'Leave blank to use the shared AFRICASTKNG sender' },
      {
        key: 'environment',
        label: 'Environment',
        type: 'select',
        defaultValue: 'live',
        options: [
          { value: 'live', label: 'Live' },
          { value: 'sandbox', label: 'Sandbox' },
        ],
      },
    ],
  },
  TEXIN: {
    key: 'TEXIN',
    name: 'Texin SMS',
    region: 'Kenya',
    description: 'Texin bulk SMS API (sms.texin.co.ke). Find your API key on the Texin dashboard.',
    docsUrl: 'https://sms.texin.co.ke/docs',
    canVerifyWithoutSending: true,
    fields: [
      { key: 'apiKey', label: 'API key', secret: true, required: true },
      { key: 'senderId', label: 'Sender ID', placeholder: 'Leave blank to use your account default' },
      { key: 'baseUrl', label: 'API base URL', type: 'url', defaultValue: 'https://sms.texin.co.ke/api' },
    ],
  },
  TEXTSMS: {
    key: 'TEXTSMS',
    name: 'TextSMS Kenya',
    region: 'Kenya',
    description: 'TextSMS bulk SMS API (sms.textsms.co.ke) with a registered sender ID.',
    docsUrl: 'https://textsms.co.ke/bulk-sms-api/',
    canVerifyWithoutSending: true,
    fields: [
      { key: 'partnerId', label: 'Partner ID', required: true },
      { key: 'apiKey', label: 'API key', secret: true, required: true },
      { key: 'senderId', label: 'Sender ID (shortcode)', required: true, placeholder: 'e.g. TEXTSMS' },
      { key: 'baseUrl', label: 'API base URL', type: 'url', defaultValue: 'https://sms.textsms.co.ke' },
    ],
  },
  MOBILESASA: {
    key: 'MOBILESASA',
    name: 'Mobile Sasa',
    region: 'Kenya',
    description: 'Mobile Sasa bulk SMS with a registered sender ID.',
    docsUrl: 'https://docs.mobilesasa.com',
    canVerifyWithoutSending: false,
    fields: [
      { key: 'apiToken', label: 'API token', secret: true, required: true },
      { key: 'senderId', label: 'Sender ID', required: true, placeholder: 'e.g. MOBILESASA' },
      { key: 'baseUrl', label: 'API base URL', type: 'url', defaultValue: 'https://api.mobilesasa.com' },
    ],
  },
  TWILIO: {
    key: 'TWILIO',
    name: 'Twilio',
    region: 'Global',
    description: 'Twilio Programmable Messaging for international delivery.',
    docsUrl: 'https://www.twilio.com/docs/messaging/api/message-resource',
    canVerifyWithoutSending: true,
    fields: [
      { key: 'accountSid', label: 'Account SID', required: true, placeholder: 'AC...' },
      { key: 'authToken', label: 'Auth token', secret: true, required: true },
      { key: 'fromNumber', label: 'From number or alphanumeric sender', placeholder: '+15005550006' },
      { key: 'messagingServiceSid', label: 'Messaging service SID (optional)', placeholder: 'MG...', hint: 'Used instead of the From number when set.' },
    ],
  },
  GENERIC_HTTP: {
    key: 'GENERIC_HTTP',
    name: 'Generic HTTP gateway',
    region: 'Any',
    description: 'Connect any SMS gateway with an HTTPS API (e.g. Texin, Onfon, Advanta, Celcom).',
    canVerifyWithoutSending: false,
    fields: [
      { key: 'url', label: 'Send endpoint URL', type: 'url', required: true, placeholder: 'https://api.example.com/sms/send' },
      {
        key: 'method',
        label: 'HTTP method',
        type: 'select',
        defaultValue: 'POST',
        options: [
          { value: 'POST', label: 'POST' },
          { value: 'GET', label: 'GET (parameters in the query string)' },
        ],
      },
      {
        key: 'bodyFormat',
        label: 'Body format',
        type: 'select',
        defaultValue: 'JSON',
        options: [
          { value: 'JSON', label: 'JSON' },
          { value: 'FORM', label: 'Form URL-encoded' },
        ],
      },
      {
        key: 'authType',
        label: 'Authentication',
        type: 'select',
        defaultValue: 'BEARER',
        options: [
          { value: 'NONE', label: 'None / key in body' },
          { value: 'BEARER', label: 'Bearer token' },
          { value: 'BASIC', label: 'Basic auth (username + secret)' },
          { value: 'HEADER', label: 'Custom header' },
        ],
      },
      { key: 'authHeaderName', label: 'Custom header name', placeholder: 'e.g. X-API-Key' },
      { key: 'username', label: 'Username (basic auth)' },
      { key: 'apiKey', label: 'API key / token / password', secret: true },
      { key: 'senderId', label: 'Sender ID' },
      {
        key: 'phoneFormat',
        label: 'Phone number format',
        type: 'select',
        defaultValue: 'DIGITS',
        options: [
          { value: 'DIGITS', label: '254712345678' },
          { value: 'E164_PLUS', label: '+254712345678' },
          { value: 'LOCAL', label: '0712345678' },
        ],
      },
      {
        key: 'bodyTemplate',
        label: 'Request parameters (JSON template)',
        type: 'textarea',
        required: true,
        defaultValue: '{\n  "to": "{{to}}",\n  "message": "{{message}}",\n  "from": "{{sender}}"\n}',
        hint: 'Placeholders: {{to}}, {{message}}, {{sender}}, {{apiKey}}, {{username}}.',
      },
      { key: 'successMatch', label: 'Success text in response (optional)', placeholder: 'e.g. "success":true' },
      { key: 'messageIdPath', label: 'Message ID path in JSON response (optional)', placeholder: 'e.g. data.messageId' },
    ],
  },
};

export function isSmsProviderKey(value: unknown): value is SmsProviderKey {
  return typeof value === 'string' && (SMS_PROVIDER_KEYS as string[]).includes(value);
}

export interface ProviderCredentials {
  config: Record<string, string>;
  secrets: Record<string, string>;
}

export interface ProviderSendResult {
  ok: boolean;
  messageId?: string;
  error?: string;
  /** True when retrying later may succeed (network errors, 5xx, rate limiting). */
  transient?: boolean;
}

const TIMEOUT_MS = 15000;

function cfg(creds: ProviderCredentials, key: string): string {
  const raw = creds.secrets[key] ?? creds.config[key];
  return typeof raw === 'string' ? raw.trim() : '';
}

/** Fill blank non-secret fields with this provider's defaults (e.g. API base URL). */
function withDefaults(provider: SmsProviderKey, creds: ProviderCredentials): ProviderCredentials {
  const config: Record<string, string> = { ...(creds.config || {}) };
  for (const f of SMS_PROVIDERS[provider].fields) {
    if (!f.secret && f.defaultValue && !String(config[f.key] ?? '').trim()) config[f.key] = f.defaultValue;
  }
  return { config, secrets: creds.secrets || {} };
}

/** Report which required fields are missing for a provider. */
export function missingProviderFields(provider: SmsProviderKey, rawCreds: ProviderCredentials): string[] {
  const creds = withDefaults(provider, rawCreds);
  const def = SMS_PROVIDERS[provider];
  const missing = def.fields.filter((f) => f.required && !cfg(creds, f.key)).map((f) => f.label);
  if (provider === 'TWILIO' && !cfg(creds, 'fromNumber') && !cfg(creds, 'messagingServiceSid')) {
    missing.push('From number or messaging service SID');
  }
  return missing;
}

function classifyHttpError(err: unknown, prefix: string): ProviderSendResult {
  const axErr = err as AxiosError<any>;
  const status = axErr?.response?.status;
  const body = axErr?.response?.data;
  const detail =
    (body && typeof body === 'object' && (body.message || body.error || body.errorMessage || body.description)) ||
    (typeof body === 'string' ? body.slice(0, 300) : '') ||
    axErr?.message ||
    'request failed';
  if (!status) {
    return { ok: false, transient: true, error: `${prefix}: ${detail}` };
  }
  const transient = status >= 500 || status === 429 || status === 408;
  return { ok: false, transient, error: `${prefix} (HTTP ${status}): ${String(detail).slice(0, 300)}` };
}

function baseUrl(raw: string, fallback: string): string {
  const v = (raw || fallback).trim().replace(/\/+$/, '');
  return /^https?:\/\//i.test(v) ? v : fallback;
}

// ── SSRF guard for user-supplied gateway URLs ─────────────────────────

function isPrivateAddress(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return (
      a === 10 ||
      a === 127 ||
      a === 0 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127) ||
      a >= 224
    );
  }
  const lower = ip.toLowerCase();
  if (lower.startsWith('::ffff:')) return isPrivateAddress(lower.slice(7));
  return lower === '::1' || lower === '::' || lower.startsWith('fc') || lower.startsWith('fd') || lower.startsWith('fe80');
}

/** Only public HTTPS hosts are allowed for custom gateways (blocks requests into the server's own network). */
export async function assertSafeGatewayUrl(rawUrl: string): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('Gateway URL is not a valid URL.');
  }
  if (parsed.protocol !== 'https:') throw new Error('Gateway URL must use https://');
  if (parsed.username || parsed.password) throw new Error('Put credentials in the authentication fields, not the URL.');
  const host = parsed.hostname.replace(/^\[|\]$/g, '');
  if (!host || host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) {
    throw new Error('Gateway URL must point to a public host.');
  }
  const addresses = net.isIP(host) ? [host] : (await dns.lookup(host, { all: true })).map((a) => a.address);
  if (!addresses.length || addresses.some(isPrivateAddress)) {
    throw new Error('Gateway URL must point to a public host.');
  }
  return parsed;
}

// ── Generic template rendering ────────────────────────────────────────

function renderTemplateValue(value: unknown, vars: Record<string, string>): unknown {
  if (typeof value === 'string') {
    return value.replace(/\{\{\s*(\w+)\s*\}\}/g, (_m, name) => (name in vars ? vars[name] : ''));
  }
  if (Array.isArray(value)) return value.map((v) => renderTemplateValue(v, vars));
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = renderTemplateValue(v, vars);
    return out;
  }
  return value;
}

export function renderGenericBody(template: string, vars: Record<string, string>): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(template);
  } catch {
    throw new Error('Request parameters template must be valid JSON.');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Request parameters template must be a JSON object.');
  }
  return renderTemplateValue(parsed, vars) as Record<string, unknown>;
}

function readPath(obj: any, path: string): unknown {
  return path
    .split('.')
    .filter(Boolean)
    .reduce((acc, key) => (acc == null ? undefined : acc[/^\d+$/.test(key) ? Number(key) : key]), obj);
}

// ── Adapters ──────────────────────────────────────────────────────────

async function sendAfricasTalking(creds: ProviderCredentials, to: string, text: string): Promise<ProviderSendResult> {
  const username = cfg(creds, 'username');
  const sandbox = cfg(creds, 'environment') === 'sandbox' || username === 'sandbox';
  const endpoint = sandbox
    ? 'https://api.sandbox.africastalking.com/version1/messaging'
    : 'https://api.africastalking.com/version1/messaging';
  const form = new URLSearchParams({ username, to: formatPhoneFor(to, 'E164_PLUS'), message: text });
  const senderId = cfg(creds, 'senderId');
  if (senderId) form.set('from', senderId);

  try {
    const res = await axios.post(endpoint, form.toString(), {
      headers: { apiKey: cfg(creds, 'apiKey'), Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
      timeout: TIMEOUT_MS,
    });
    const data = res.data?.SMSMessageData;
    const recipient = data?.Recipients?.[0];
    if (!recipient) {
      return { ok: false, transient: false, error: `Africa's Talking: ${data?.Message || 'message was not accepted'}` };
    }
    const code = Number(recipient.statusCode);
    if (code === 100 || code === 101 || code === 102) {
      return { ok: true, messageId: recipient.messageId };
    }
    // 500 InternalServerError, 501 GatewayError, 502 RejectedByGateway: may succeed later
    return { ok: false, transient: code >= 500, error: `Africa's Talking: ${recipient.status || 'rejected'} (${code})` };
  } catch (err) {
    return classifyHttpError(err, "Africa's Talking");
  }
}

async function sendTexin(creds: ProviderCredentials, to: string, text: string): Promise<ProviderSendResult> {
  const endpoint = `${baseUrl(cfg(creds, 'baseUrl'), 'https://sms.texin.co.ke/api')}/send_sms`;
  const body: Record<string, string> = { api_key: cfg(creds, 'apiKey'), recipient: to, message: text };
  const senderId = cfg(creds, 'senderId');
  if (senderId) body.sender_id = senderId;
  try {
    const res = await axios.post(endpoint, body, {
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      timeout: TIMEOUT_MS,
    });
    const data = res.data || {};
    if (data.success === true || data.success === 'true') {
      if (data.simulation_mode === true) {
        // Simulation mode accepts the request but sends nothing; treat it as a configuration error.
        return { ok: false, transient: false, error: 'Texin: account is in simulation mode, so no SMS was sent.' };
      }
      return { ok: true, messageId: data.message_id ? String(data.message_id) : undefined };
    }
    return { ok: false, transient: false, error: `Texin: ${data.message || data.error || 'message was not accepted'}` };
  } catch (err) {
    return classifyHttpError(err, 'Texin');
  }
}

const TEXTSMS_TRANSIENT_CODES = new Set([1005, 1006, 1008, 1009, 1010]);

async function sendTextSms(creds: ProviderCredentials, to: string, text: string): Promise<ProviderSendResult> {
  const endpoint = `${baseUrl(cfg(creds, 'baseUrl'), 'https://sms.textsms.co.ke')}/api/services/sendsms/`;
  try {
    const res = await axios.post(
      endpoint,
      {
        apikey: cfg(creds, 'apiKey'),
        partnerID: cfg(creds, 'partnerId'),
        message: text,
        shortcode: cfg(creds, 'senderId'),
        mobile: to,
      },
      { headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, timeout: TIMEOUT_MS }
    );
    const first = res.data?.responses?.[0] || res.data;
    // The API spells this key "respose-code"; accept both spellings.
    const code = Number(first?.['respose-code'] ?? first?.['response-code'] ?? first?.responseCode);
    if (code === 200) return { ok: true, messageId: first?.messageid ? String(first.messageid) : undefined };
    return {
      ok: false,
      transient: TEXTSMS_TRANSIENT_CODES.has(code),
      error: `TextSMS: ${first?.['response-description'] || 'message was not accepted'}${code ? ` (${code})` : ''}`,
    };
  } catch (err) {
    return classifyHttpError(err, 'TextSMS');
  }
}

async function sendMobileSasa(creds: ProviderCredentials, to: string, text: string): Promise<ProviderSendResult> {
  const endpoint = `${baseUrl(cfg(creds, 'baseUrl'), 'https://api.mobilesasa.com')}/v1/send/message`;
  try {
    const res = await axios.post(
      endpoint,
      { senderID: cfg(creds, 'senderId'), message: text, phone: to },
      {
        headers: {
          Authorization: `Bearer ${cfg(creds, 'apiToken')}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        timeout: TIMEOUT_MS,
      }
    );
    const data = res.data || {};
    if (data.status === true || data.status === 'true' || String(data.responseCode) === '0200') {
      return { ok: true, messageId: data.messageId ? String(data.messageId) : undefined };
    }
    return { ok: false, transient: false, error: `Mobile Sasa: ${data.message || 'message was not accepted'}` };
  } catch (err) {
    return classifyHttpError(err, 'Mobile Sasa');
  }
}

async function sendTwilio(creds: ProviderCredentials, to: string, text: string): Promise<ProviderSendResult> {
  const sid = cfg(creds, 'accountSid');
  if (!/^AC[0-9a-fA-F]{32}$/.test(sid)) {
    return { ok: false, transient: false, error: 'Twilio: Account SID must look like AC followed by 32 hex characters.' };
  }
  const form = new URLSearchParams({ To: formatPhoneFor(to, 'E164_PLUS'), Body: text });
  const messagingServiceSid = cfg(creds, 'messagingServiceSid');
  if (messagingServiceSid) form.set('MessagingServiceSid', messagingServiceSid);
  else form.set('From', cfg(creds, 'fromNumber'));

  try {
    const res = await axios.post(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`, form.toString(), {
      auth: { username: sid, password: cfg(creds, 'authToken') },
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      timeout: TIMEOUT_MS,
    });
    return { ok: true, messageId: res.data?.sid };
  } catch (err) {
    return classifyHttpError(err, 'Twilio');
  }
}

async function sendGenericHttp(creds: ProviderCredentials, to: string, text: string): Promise<ProviderSendResult> {
  let url: URL;
  try {
    url = await assertSafeGatewayUrl(cfg(creds, 'url'));
  } catch (err: any) {
    return { ok: false, transient: false, error: `Generic gateway: ${err.message}` };
  }

  const vars: Record<string, string> = {
    to: formatPhoneFor(to, (cfg(creds, 'phoneFormat') as PhoneFormat) || 'DIGITS'),
    message: text,
    sender: cfg(creds, 'senderId'),
    apiKey: cfg(creds, 'apiKey'),
    username: cfg(creds, 'username'),
  };

  let params: Record<string, unknown>;
  try {
    params = renderGenericBody(cfg(creds, 'bodyTemplate'), vars);
  } catch (err: any) {
    return { ok: false, transient: false, error: `Generic gateway: ${err.message}` };
  }

  const headers: Record<string, string> = { Accept: 'application/json' };
  const request: AxiosRequestConfig = { url: url.toString(), timeout: TIMEOUT_MS, maxRedirects: 0, headers };
  const authType = cfg(creds, 'authType');
  if (authType === 'BEARER') headers.Authorization = `Bearer ${vars.apiKey}`;
  if (authType === 'BASIC') request.auth = { username: vars.username, password: vars.apiKey };
  if (authType === 'HEADER') {
    const name = cfg(creds, 'authHeaderName');
    if (!/^[A-Za-z0-9-]{1,64}$/.test(name)) {
      return { ok: false, transient: false, error: 'Generic gateway: custom header name is invalid.' };
    }
    headers[name] = vars.apiKey;
  }

  const flat = Object.fromEntries(
    Object.entries(params).map(([k, v]) => [k, typeof v === 'object' ? JSON.stringify(v) : String(v ?? '')])
  );
  if (cfg(creds, 'method') === 'GET') {
    request.method = 'GET';
    request.params = flat;
  } else if (cfg(creds, 'bodyFormat') === 'FORM') {
    request.method = 'POST';
    headers['Content-Type'] = 'application/x-www-form-urlencoded';
    request.data = new URLSearchParams(flat).toString();
  } else {
    request.method = 'POST';
    headers['Content-Type'] = 'application/json';
    request.data = params;
  }

  try {
    const res = await axios.request({ ...request, responseType: 'text', transformResponse: (d) => d });
    const rawBody = typeof res.data === 'string' ? res.data : JSON.stringify(res.data ?? '');
    const successMatch = cfg(creds, 'successMatch');
    if (successMatch && !rawBody.includes(successMatch)) {
      return { ok: false, transient: false, error: `Generic gateway: response did not contain "${successMatch}": ${rawBody.slice(0, 200)}` };
    }
    let messageId: string | undefined;
    const idPath = cfg(creds, 'messageIdPath');
    if (idPath) {
      try {
        const found = readPath(JSON.parse(rawBody), idPath);
        if (found != null) messageId = String(found).slice(0, 255);
      } catch {
        /* non-JSON response: no id */
      }
    }
    return { ok: true, messageId };
  } catch (err) {
    return classifyHttpError(err, 'Generic gateway');
  }
}

export async function sendViaProvider(
  provider: SmsProviderKey,
  rawCreds: ProviderCredentials,
  toDigits: string,
  text: string
): Promise<ProviderSendResult> {
  const creds = withDefaults(provider, rawCreds);
  const missing = missingProviderFields(provider, creds);
  if (missing.length) {
    return { ok: false, transient: false, error: `${SMS_PROVIDERS[provider].name} is missing: ${missing.join(', ')}.` };
  }
  switch (provider) {
    case 'AFRICASTALKING':
      return sendAfricasTalking(creds, toDigits, text);
    case 'TEXIN':
      return sendTexin(creds, toDigits, text);
    case 'TEXTSMS':
      return sendTextSms(creds, toDigits, text);
    case 'MOBILESASA':
      return sendMobileSasa(creds, toDigits, text);
    case 'TWILIO':
      return sendTwilio(creds, toDigits, text);
    case 'GENERIC_HTTP':
      return sendGenericHttp(creds, toDigits, text);
    default:
      return { ok: false, transient: false, error: 'Unknown SMS provider.' };
  }
}

/** Check credentials without sending a message, where the gateway offers a balance/account endpoint. */
export async function verifyProviderCredentials(
  provider: SmsProviderKey,
  rawCreds: ProviderCredentials
): Promise<{ ok: boolean; message: string }> {
  const creds = withDefaults(provider, rawCreds);
  const missing = missingProviderFields(provider, creds);
  if (missing.length) return { ok: false, message: `Missing: ${missing.join(', ')}.` };

  try {
    if (provider === 'AFRICASTALKING') {
      const username = cfg(creds, 'username');
      const sandbox = cfg(creds, 'environment') === 'sandbox' || username === 'sandbox';
      const host = sandbox ? 'https://api.sandbox.africastalking.com' : 'https://api.africastalking.com';
      const res = await axios.get(`${host}/version1/user`, {
        params: { username },
        headers: { apiKey: cfg(creds, 'apiKey'), Accept: 'application/json' },
        timeout: TIMEOUT_MS,
      });
      return { ok: true, message: `Connected to Africa's Talking. Balance: ${res.data?.UserData?.balance ?? 'n/a'}.` };
    }
    if (provider === 'TEXIN') {
      const endpoint = `${baseUrl(cfg(creds, 'baseUrl'), 'https://sms.texin.co.ke/api')}/get_balance`;
      const res = await axios.post(
        endpoint,
        { api_key: cfg(creds, 'apiKey') },
        { headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, timeout: TIMEOUT_MS }
      );
      if (res.data?.success === true || res.data?.sms_balance !== undefined) {
        const who = res.data?.username ? ` as "${res.data.username}"` : '';
        return { ok: true, message: `Connected to Texin${who}. SMS balance: ${res.data?.sms_balance ?? 'n/a'}.` };
      }
      return { ok: false, message: `Texin: ${res.data?.message || 'could not read the account balance'}` };
    }
    if (provider === 'TEXTSMS') {
      const endpoint = `${baseUrl(cfg(creds, 'baseUrl'), 'https://sms.textsms.co.ke')}/api/services/getbalance/`;
      const res = await axios.post(
        endpoint,
        { apikey: cfg(creds, 'apiKey'), partnerID: cfg(creds, 'partnerId') },
        { headers: { 'Content-Type': 'application/json' }, timeout: TIMEOUT_MS }
      );
      if (res.data?.credit !== undefined) return { ok: true, message: `Connected to TextSMS. Credit: ${res.data.credit}.` };
      return { ok: false, message: `TextSMS: ${res.data?.['response-description'] || 'could not read the account balance'}` };
    }
    if (provider === 'TWILIO') {
      const sid = cfg(creds, 'accountSid');
      const res = await axios.get(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}.json`, {
        auth: { username: sid, password: cfg(creds, 'authToken') },
        timeout: TIMEOUT_MS,
      });
      return { ok: true, message: `Connected to Twilio account "${res.data?.friendly_name || sid}" (${res.data?.status || 'active'}).` };
    }
    if (provider === 'GENERIC_HTTP') {
      await assertSafeGatewayUrl(cfg(creds, 'url'));
      renderGenericBody(cfg(creds, 'bodyTemplate'), { to: '', message: '', sender: '', apiKey: '', username: '' });
      return { ok: true, message: 'Settings look valid. Send a test SMS to confirm delivery.' };
    }
    return { ok: true, message: 'All required fields are filled in. Send a test SMS to confirm delivery.' };
  } catch (err: any) {
    if (err?.isAxiosError) return { ok: false, message: classifyHttpError(err, SMS_PROVIDERS[provider].name).error || 'Verification failed.' };
    return { ok: false, message: err?.message || 'Verification failed.' };
  }
}
