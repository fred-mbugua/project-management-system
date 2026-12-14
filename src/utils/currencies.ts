// ══════════════════════════════════════════════════════════════════════
// World ISO 4217 Currency Catalog, Validation & Formatting Utility
// Supports all active world currencies with strict allow-list validation
// ══════════════════════════════════════════════════════════════════════

export interface CurrencyOption {
  code: string;
  name: string;
  symbol: string;
  label: string;
  keywords: string;
  popular: boolean;
}

export const DEFAULT_FALLBACK_CURRENCY = 'KES';

export const POPULAR_CURRENCY_CODES: readonly string[] = [
  'KES',
  'USD',
  'EUR',
  'GBP',
  'UGX',
  'TZS',
  'RWF',
  'ZAR',
  'NGN',
  'GHS',
  'AED',
  'SAR',
  'CAD',
  'AUD',
  'CHF',
  'INR',
  'CNY',
  'JPY',
];

// Country / region / alias search keywords for instant fuzzy matching in searchable dropdowns
const CURRENCY_KEYWORDS: Record<string, string> = {
  AED: 'United Arab Emirates Dubai Abu Dhabi UAE Dirham',
  AFN: 'Afghanistan Afghani',
  ALL: 'Albania Lek',
  AMD: 'Armenia Dram',
  ANG: 'Netherlands Antilles Curacao Sint Maarten Guilder',
  AOA: 'Angola Kwanza',
  ARS: 'Argentina Peso',
  AUD: 'Australia Australian Dollar',
  AWG: 'Aruba Florin',
  AZN: 'Azerbaijan Manat',
  BAM: 'Bosnia Herzegovina Convertible Mark',
  BBD: 'Barbados Dollar',
  BDT: 'Bangladesh Taka',
  BGN: 'Bulgaria Lev',
  BHD: 'Bahrain Dinar',
  BIF: 'Burundi Franc',
  BMD: 'Bermuda Dollar',
  BND: 'Brunei Dollar',
  BOB: 'Bolivia Boliviano',
  BRL: 'Brazil Real',
  BSD: 'Bahamas Dollar',
  BTN: 'Bhutan Ngultrum',
  BWP: 'Botswana Pula',
  BYN: 'Belarus Ruble',
  BZD: 'Belize Dollar',
  CAD: 'Canada Canadian Dollar',
  CDF: 'Congo DRC Congolese Franc',
  CHF: 'Switzerland Swiss Franc Liechtenstein',
  CLP: 'Chile Peso',
  CNY: 'China Chinese Yuan Renminbi RMB',
  COP: 'Colombia Peso',
  CRC: 'Costa Rica Colon',
  CUC: 'Cuba Convertible Peso',
  CUP: 'Cuba Peso',
  CVE: 'Cape Verde Escudo',
  CZK: 'Czech Republic Czechia Koruna',
  DJF: 'Djibouti Franc',
  DKK: 'Denmark Danish Krone Greenland',
  DOP: 'Dominican Republic Peso',
  DZD: 'Algeria Dinar',
  EGP: 'Egypt Egyptian Pound',
  ERN: 'Eritrea Nakfa',
  ETB: 'Ethiopia Ethiopian Birr',
  EUR: 'Europe Eurozone Germany France Italy Spain Netherlands Belgium Austria Ireland Portugal Finland Greece',
  FJD: 'Fiji Dollar',
  FKP: 'Falkland Islands Pound',
  GBP: 'United Kingdom UK Britain England Scotland Wales Sterling Pound',
  GEL: 'Georgia Lari',
  GHS: 'Ghana Ghanaian Cedi',
  GIP: 'Gibraltar Pound',
  GMD: 'Gambia Dalasi',
  GNF: 'Guinea Franc',
  GTQ: 'Guatemala Quetzal',
  GYD: 'Guyana Dollar',
  HKD: 'Hong Kong Dollar',
  HNL: 'Honduras Lempira',
  HRK: 'Croatia Kuna',
  HTG: 'Haiti Gourde',
  HUF: 'Hungary Forint',
  IDR: 'Indonesia Rupiah',
  ILS: 'Israel Shekel Sheqel',
  INR: 'India Indian Rupee',
  IQD: 'Iraq Dinar',
  IRR: 'Iran Rial',
  ISK: 'Iceland Krona',
  JMD: 'Jamaica Dollar',
  JOD: 'Jordan Dinar',
  JPY: 'Japan Japanese Yen',
  KES: 'Kenya Kenyan Shilling Nairobi KSh',
  KGS: 'Kyrgyzstan Som',
  KHR: 'Cambodia Riel',
  KMF: 'Comoros Franc',
  KPW: 'North Korea Won',
  KRW: 'South Korea Korean Won',
  KWD: 'Kuwait Dinar',
  KYD: 'Cayman Islands Dollar',
  KZT: 'Kazakhstan Tenge',
  LAK: 'Laos Kip',
  LBP: 'Lebanon Pound',
  LKR: 'Sri Lanka Rupee',
  LRD: 'Liberia Dollar',
  LSL: 'Lesotho Loti',
  LYD: 'Libya Dinar',
  MAD: 'Morocco Dirham',
  MDL: 'Moldova Leu',
  MGA: 'Madagascar Ariary',
  MKD: 'North Macedonia Denar',
  MMK: 'Myanmar Burma Kyat',
  MNT: 'Mongolia Tugrik',
  MOP: 'Macau Pataca',
  MRU: 'Mauritania Ouguiya',
  MUR: 'Mauritius Rupee',
  MVR: 'Maldives Rufiyaa',
  MWK: 'Malawi Kwacha',
  MXN: 'Mexico Mexican Peso',
  MYR: 'Malaysia Ringgit',
  MZN: 'Mozambique Metical',
  NAD: 'Namibia Dollar',
  NGN: 'Nigeria Nigerian Naira Lagos',
  NIO: 'Nicaragua Cordoba',
  NOK: 'Norway Norwegian Krone',
  NPR: 'Nepal Rupee',
  NZD: 'New Zealand Dollar',
  OMR: 'Oman Rial',
  PAB: 'Panama Balboa',
  PEN: 'Peru Sol',
  PGK: 'Papua New Guinea Kina',
  PHP: 'Philippines Peso',
  PKR: 'Pakistan Rupee',
  PLN: 'Poland Zloty',
  PYG: 'Paraguay Guarani',
  QAR: 'Qatar Riyal',
  RON: 'Romania Leu',
  RSD: 'Serbia Dinar',
  RUB: 'Russia Russian Ruble',
  RWF: 'Rwanda Rwandan Franc Kigali',
  SAR: 'Saudi Arabia Riyal',
  SBD: 'Solomon Islands Dollar',
  SCR: 'Seychelles Rupee',
  SDG: 'Sudan Pound',
  SEK: 'Sweden Swedish Krona',
  SGD: 'Singapore Dollar',
  SHP: 'Saint Helena Pound',
  SLE: 'Sierra Leone Leone',
  SLL: 'Sierra Leone Leone',
  SOS: 'Somalia Somali Shilling',
  SRD: 'Suriname Dollar',
  SSP: 'South Sudan Pound',
  STN: 'Sao Tome Principe Dobra',
  SVC: 'El Salvador Colon',
  SYP: 'Syria Pound',
  SZL: 'Eswatini Swaziland Lilangeni',
  THB: 'Thailand Thai Baht',
  TJS: 'Tajikistan Somoni',
  TMT: 'Turkmenistan Manat',
  TND: 'Tunisia Dinar',
  TOP: 'Tonga Paanga',
  TRY: 'Turkey Turkish Lira',
  TTD: 'Trinidad Tobago Dollar',
  TWD: 'Taiwan New Dollar',
  TZS: 'Tanzania Tanzanian Shilling Dar es Salaam',
  UAH: 'Ukraine Hryvnia',
  UGX: 'Uganda Ugandan Shilling Kampala',
  USD: 'United States America USA US Dollar Buck Greenback',
  UYU: 'Uruguay Peso',
  UZS: 'Uzbekistan Som',
  VES: 'Venezuela Bolivar',
  VND: 'Vietnam Vietnamese Dong',
  VUV: 'Vanuatu Vatu',
  WST: 'Samoa Tala',
  XAF: 'Central African CFA Franc Cameroon Gabon Chad Congo',
  XCD: 'East Caribbean Dollar',
  XCG: 'Caribbean Guilder Curacao Sint Maarten',
  XOF: 'West African CFA Franc Senegal Ivory Coast Benin Mali Niger Togo',
  XPF: 'CFP Franc Polynesia New Caledonia',
  YER: 'Yemen Rial',
  ZAR: 'South Africa South African Rand Johannesburg Cape Town',
  ZMW: 'Zambia Zambian Kwacha Lusaka',
  ZWG: 'Zimbabwe Gold',
  ZWL: 'Zimbabwe Dollar',
};

// Static ISO 4217 fallback list in case Intl.supportedValuesOf is unavailable in an older runtime
const FALLBACK_ISO_CURRENCIES: readonly string[] = Object.keys(CURRENCY_KEYWORDS);

const FALLBACK_CURRENCY_NAMES: Record<string, string> = {
  KES: 'Kenyan Shilling',
  USD: 'US Dollar',
  EUR: 'Euro',
  GBP: 'British Pound',
  UGX: 'Ugandan Shilling',
  TZS: 'Tanzanian Shilling',
  RWF: 'Rwandan Franc',
  ZAR: 'South African Rand',
  NGN: 'Nigerian Naira',
  GHS: 'Ghanaian Cedi',
  AED: 'UAE Dirham',
  SAR: 'Saudi Riyal',
  CAD: 'Canadian Dollar',
  AUD: 'Australian Dollar',
  CHF: 'Swiss Franc',
  INR: 'Indian Rupee',
  CNY: 'Chinese Yuan',
  JPY: 'Japanese Yen',
};

const SYMBOL_OVERRIDES: Record<string, string> = {
  KES: 'KSh',
  UGX: 'USh',
  TZS: 'TSh',
  RWF: 'RF',
  ZAR: 'R',
  NGN: '₦',
  GHS: 'GH₵',
  AED: 'AED',
  SAR: 'SAR',
  USD: '$',
  EUR: '€',
  GBP: '£',
  JPY: '¥',
  CNY: '¥',
  INR: '₹',
  CAD: 'CA$',
  AUD: 'A$',
  CHF: 'CHF',
};

function discoverIsoCurrencyCodes(): string[] {
  const codeSet = new Set<string>();
  try {
    const intlAny = Intl as any;
    if (typeof intlAny.supportedValuesOf === 'function') {
      const supported: string[] = intlAny.supportedValuesOf('currency');
      for (const raw of supported) {
        const code = String(raw || '').trim().toUpperCase();
        if (/^[A-Z]{3}$/.test(code)) {
          codeSet.add(code);
        }
      }
    }
  } catch {
    // Fall back to static ISO 4217 code list
  }

  for (const code of FALLBACK_ISO_CURRENCIES) {
    codeSet.add(code);
  }

  // Exclude non-circulating / special fund / precious metal / testing codes
  const excluded = new Set(['XXX', 'XTS', 'XAU', 'XAG', 'XPT', 'XPD', 'XDR', 'XBA', 'XBB', 'XBC', 'XBD', 'XSU', 'XUA', 'USN', 'USS', 'BOV', 'CHE', 'CHW', 'CLF', 'COU', 'MXV', 'UYI', 'UYW']);
  for (const ex of excluded) {
    codeSet.delete(ex);
  }

  return Array.from(codeSet).sort();
}

function resolveCurrencyName(code: string, displayNames: Intl.DisplayNames | null): string {
  if (displayNames) {
    try {
      const resolved = displayNames.of(code);
      if (resolved && resolved !== code) {
        return resolved;
      }
    } catch {
      // ignore
    }
  }
  return FALLBACK_CURRENCY_NAMES[code] || code;
}

function resolveCurrencySymbol(code: string): string {
  if (SYMBOL_OVERRIDES[code]) {
    return SYMBOL_OVERRIDES[code];
  }
  try {
    const parts = new Intl.NumberFormat('en', {
      style: 'currency',
      currency: code,
      currencyDisplay: 'narrowSymbol',
    }).formatToParts(0);
    const sym = parts.find((p) => p.type === 'currency')?.value;
    if (sym) return sym;
  } catch {
    // ignore
  }
  return code;
}

function buildWorldCurrencyCatalog(): CurrencyOption[] {
  let displayNames: Intl.DisplayNames | null = null;
  try {
    displayNames = new Intl.DisplayNames(['en'], { type: 'currency' });
  } catch {
    displayNames = null;
  }

  const popularSet = new Set(POPULAR_CURRENCY_CODES);
  const codes = discoverIsoCurrencyCodes();

  return codes.map((code) => {
    const name = resolveCurrencyName(code, displayNames);
    const symbol = resolveCurrencySymbol(code);
    const label = symbol && symbol !== code ? `${code} — ${name} (${symbol})` : `${code} — ${name}`;
    const keywords = [code, name, symbol, CURRENCY_KEYWORDS[code] || ''].filter(Boolean).join(' ');
    return {
      code,
      name,
      symbol,
      label,
      keywords,
      popular: popularSet.has(code),
    };
  });
}

export const WORLD_CURRENCIES: readonly CurrencyOption[] = buildWorldCurrencyCatalog();

const CURRENCY_MAP = new Map<string, CurrencyOption>(
  WORLD_CURRENCIES.map((c) => [c.code, c])
);

export const POPULAR_CURRENCIES: readonly CurrencyOption[] = POPULAR_CURRENCY_CODES
  .map((code) => CURRENCY_MAP.get(code))
  .filter((c): c is CurrencyOption => Boolean(c));

export const OTHER_WORLD_CURRENCIES: readonly CurrencyOption[] = WORLD_CURRENCIES.filter(
  (c) => !c.popular
);

/**
 * Strict allow-list validation for ISO 4217 currency codes.
 */
export function isValidCurrencyCode(code: unknown): boolean {
  if (typeof code !== 'string') return false;
  const upper = code.trim().toUpperCase();
  return /^[A-Z]{3}$/.test(upper) && CURRENCY_MAP.has(upper);
}

/**
 * Normalize a currency code with strict allow-list enforcement and safe fallback.
 */
export function normalizeCurrencyCode(
  code: unknown,
  fallback: string = DEFAULT_FALLBACK_CURRENCY
): string {
  if (typeof code === 'string') {
    const upper = code.trim().toUpperCase();
    if (/^[A-Z]{3}$/.test(upper) && CURRENCY_MAP.has(upper)) {
      return upper;
    }
  }
  const safeFallback =
    typeof fallback === 'string' && CURRENCY_MAP.has(fallback.trim().toUpperCase())
      ? fallback.trim().toUpperCase()
      : DEFAULT_FALLBACK_CURRENCY;
  return safeFallback;
}

/**
 * Normalize an optional/nullable currency code (for tenant default currency setting).
 * Returns null if empty/unset/invalid.
 */
export function normalizeNullableCurrencyCode(code: unknown): string | null {
  if (typeof code !== 'string') return null;
  const upper = code.trim().toUpperCase();
  if (!upper) return null;
  return CURRENCY_MAP.has(upper) ? upper : null;
}

/**
 * Look up currency metadata by code.
 */
export function getCurrencyOption(code: unknown): CurrencyOption {
  const normalized = normalizeCurrencyCode(code);
  return (
    CURRENCY_MAP.get(normalized) || {
      code: DEFAULT_FALLBACK_CURRENCY,
      name: 'Kenyan Shilling',
      symbol: 'KSh',
      label: 'KES — Kenyan Shilling (KSh)',
      keywords: 'KES Kenya Kenyan Shilling',
      popular: true,
    }
  );
}

/**
 * Format a numeric monetary value using an unambiguous, PDF-font-safe ISO currency prefix
 * (e.g. "USD 1,250.00", "KES 25,000.00", "EUR 890.50").
 */
export function formatCurrency(
  amount: number | string | null | undefined,
  currencyCode?: string | null
): string {
  const code = normalizeCurrencyCode(currencyCode);
  const raw = typeof amount === 'number' ? amount : parseFloat(String(amount ?? 0));
  const safeNum = Number.isFinite(raw) ? raw : 0;
  const formattedNumber = safeNum.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return `${code} ${formattedNumber}`;
}
