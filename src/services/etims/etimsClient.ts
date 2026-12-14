// ══════════════════════════════════════════════════════════════════════
// KRA eTIMS OSCU (Online Sales Control Unit) HTTP client
//
// Every wire-level detail of the KRA integration lives in this file:
// base URLs, endpoint paths, code values and date formats. Values follow
// KRA's OSCU specification as implemented by public integrations; confirm
// them against KRA's sandbox before going live. Base URLs can be
// overridden without a code change:
//   ETIMS_SANDBOX_URL     (default https://etims-api-sbx.kra.go.ke/etims-api)
//   ETIMS_PRODUCTION_URL  (default https://etims-api.kra.go.ke/etims-api)
// ══════════════════════════════════════════════════════════════════════

import axios, { AxiosError } from 'axios';
import logger from '../../utils/logger';

const etimsLogger = logger.child('EtimsClient');

export type EtimsEnvironment = 'sandbox' | 'production';

export const ETIMS_ENDPOINTS = {
  initialize: '/selectInitOsdcInfo',
  saveItem: '/saveItem',
  saveSale: '/saveTrnsSalesOsdc',
} as const;

/** Defaults for a service business. Code lists come from KRA's /selectCodeList. */
export const ETIMS_CODES = {
  originCountry: 'KE',
  itemTypeService: '3',      // 1 raw material, 2 finished product, 3 service
  packagingUnit: 'NT',       // no packaging
  quantityUnit: 'U',         // pieces / items
  salesType: 'N',            // normal sale
  receiptTypeSale: 'S',      // S sale, R credit note
  paymentType: '01',
  salesStatusApproved: '02',
  successCode: '000',
} as const;

/** KRA tax categories and their rates (percent). */
export const ETIMS_TAX_RATES: Record<'A' | 'B' | 'C' | 'D' | 'E', number> = {
  A: 0,   // exempt
  B: 16,  // standard VAT
  C: 0,   // zero rated
  D: 0,   // non-VAT
  E: 8,   // reduced rate
};
export type EtimsTaxCode = keyof typeof ETIMS_TAX_RATES;

export interface EtimsCredentials {
  environment: EtimsEnvironment;
  tin: string;
  branchId: string;
  cmcKey?: string | null;
}

export interface EtimsResponse<T = any> {
  ok: boolean;
  resultCd: string;
  resultMsg: string;
  resultDt?: string;
  data: T | null;
  /** Transport-level failure (timeout, DNS, HTTP 5xx). Safe to retry. */
  transient: boolean;
}

export function etimsBaseUrl(environment: EtimsEnvironment): string {
  const fromEnv = environment === 'production' ? process.env.ETIMS_PRODUCTION_URL : process.env.ETIMS_SANDBOX_URL;
  const fallback = environment === 'production'
    ? 'https://etims-api.kra.go.ke/etims-api'
    : 'https://etims-api-sbx.kra.go.ke/etims-api';
  return String(fromEnv || fallback).replace(/\/+$/, '');
}

/** Public receipt verification page encoded in the invoice QR code. */
export function etimsVerificationUrl(environment: EtimsEnvironment, tin: string, branchId: string, receiptSignature: string): string {
  const host = environment === 'production' ? 'https://etims.kra.go.ke' : 'https://etims-sbx.kra.go.ke';
  return `${host}/common/link/etims/receipt/indexEtimsReceiptData?Data=${encodeURIComponent(`${tin}${branchId}${receiptSignature}`)}`;
}

/** yyyyMMddHHmmss in East Africa Time, as eTIMS expects. */
export function etimsDateTime(date: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Africa/Nairobi',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
  }).formatToParts(date);
  const get = (type: string) => parts.find((p) => p.type === type)?.value || '00';
  const hour = get('hour') === '24' ? '00' : get('hour');
  return `${get('year')}${get('month')}${get('day')}${hour}${get('minute')}${get('second')}`;
}

/** yyyyMMdd in East Africa Time. */
export function etimsDate(date: Date = new Date()): string {
  return etimsDateTime(date).slice(0, 8);
}

async function post<T>(creds: EtimsCredentials, path: string, body: Record<string, unknown>, withKey: boolean): Promise<EtimsResponse<T>> {
  const url = `${etimsBaseUrl(creds.environment)}${path}`;
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    tin: creds.tin,
    bhfId: creds.branchId,
  };
  if (withKey) {
    if (!creds.cmcKey) {
      return { ok: false, resultCd: 'NO_KEY', resultMsg: 'Device is not initialised (missing communication key).', data: null, transient: false };
    }
    headers.cmcKey = creds.cmcKey;
  }

  try {
    const res = await axios.post(url, body, { headers, timeout: 25000, validateStatus: () => true });
    if (res.status >= 500) {
      return { ok: false, resultCd: `HTTP_${res.status}`, resultMsg: `KRA eTIMS is unavailable (HTTP ${res.status}).`, data: null, transient: true };
    }
    const payload = res.data && typeof res.data === 'object' ? res.data : {};
    const resultCd = String(payload.resultCd ?? (res.status >= 400 ? `HTTP_${res.status}` : ''));
    const resultMsg = String(payload.resultMsg ?? (res.status >= 400 ? `Request rejected (HTTP ${res.status}).` : 'No response message.'));
    return {
      ok: resultCd === ETIMS_CODES.successCode,
      resultCd,
      resultMsg,
      resultDt: payload.resultDt,
      data: (payload.data ?? null) as T | null,
      transient: false,
    };
  } catch (err) {
    const e = err as AxiosError;
    etimsLogger.warn('eTIMS request failed', { path, environment: creds.environment, code: e.code, message: e.message });
    return {
      ok: false,
      resultCd: e.code || 'NETWORK',
      resultMsg: e.code === 'ECONNABORTED' ? 'KRA eTIMS did not respond in time.' : 'Could not reach KRA eTIMS.',
      data: null,
      transient: true,
    };
  }
}

export interface EtimsInitInfo {
  cmcKey?: string;
  sdcId?: string;
  mrcNo?: string;
  tradeNm?: string;
  bhfNm?: string;
}

export const EtimsClient = {
  /** Device initialisation: exchanges PIN + branch + device serial for the communication key. */
  initialize(creds: EtimsCredentials, deviceSerial: string) {
    return post<{ info?: EtimsInitInfo }>(creds, ETIMS_ENDPOINTS.initialize, {
      tin: creds.tin,
      bhfId: creds.branchId,
      dvcSrlNo: deviceSerial,
    }, false);
  },

  saveItem(creds: EtimsCredentials, item: Record<string, unknown>) {
    return post(creds, ETIMS_ENDPOINTS.saveItem, { tin: creds.tin, bhfId: creds.branchId, ...item }, true);
  },

  saveSale(creds: EtimsCredentials, sale: Record<string, unknown>) {
    return post<{ curRcptNo?: number; totRcptNo?: number; intrlData?: string; rcptSign?: string; sdcDateTime?: string }>(
      creds, ETIMS_ENDPOINTS.saveSale, { tin: creds.tin, bhfId: creds.branchId, ...sale }, true
    );
  },
};
