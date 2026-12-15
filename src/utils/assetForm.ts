// ══════════════════════════════════════════════════════════════════════
// Asset Form Parsing (pure validation, no I/O)
// ══════════════════════════════════════════════════════════════════════

import { isIsoDate } from './expensePeriods';
import type { ParseResult } from './expenseForm';

export const ASSET_STATUSES = ['AVAILABLE', 'ASSIGNED', 'UNDER_MAINTENANCE', 'RETURNED_TO_CLIENT', 'RETIRED', 'LOST_DAMAGED'] as const;
export type AssetStatus = (typeof ASSET_STATUSES)[number];
/** Statuses a person may set directly; ASSIGNED and RETURNED_TO_CLIENT come from their own actions. */
export const MANUAL_ASSET_STATUSES: AssetStatus[] = ['AVAILABLE', 'UNDER_MAINTENANCE', 'RETIRED', 'LOST_DAMAGED'];

export const ASSET_CONDITIONS = ['NEW', 'GOOD', 'FAIR', 'POOR', 'DAMAGED'] as const;
export type AssetCondition = (typeof ASSET_CONDITIONS)[number];

export const ASSET_STATUS_LABELS: Record<AssetStatus, string> = {
  AVAILABLE: 'Available',
  ASSIGNED: 'In use',
  UNDER_MAINTENANCE: 'Under maintenance',
  RETURNED_TO_CLIENT: 'Returned to client',
  RETIRED: 'Retired',
  LOST_DAMAGED: 'Lost / damaged',
};

export const ASSET_CONDITION_LABELS: Record<AssetCondition, string> = {
  NEW: 'New',
  GOOD: 'Good',
  FAIR: 'Fair',
  POOR: 'Poor',
  DAMAGED: 'Damaged',
};

export interface AssetInput {
  name: string;
  assetTag: string | null;
  autoTag: boolean;
  serialNumber: string | null;
  modelName: string | null;
  manufacturer: string | null;
  category: string | null;
  description: string | null;
  labels: string[];
  ownership: 'TENANT' | 'CLIENT';
  clientId: string | null;
  pendingClientName: string | null;
  pendingClientEmail: string | null;
  pendingClientPhone: string | null;
  pendingClientKraPin: string | null;
  receivedFrom: string | null;
  receivedDate: string | null;
  receivedCondition: AssetCondition | null;
  receivedNotes: string | null;
  expectedReturnDate: string | null;
  purchaseDate: string | null;
  purchaseCost: number | null;
  supplier: string | null;
  projectId: string | null;
}

function str(body: Record<string, any>, key: string, max = 255): string {
  const raw = body[key];
  const v = Array.isArray(raw) ? raw[0] : raw;
  // Strip control characters (keeps tabs/newlines in long text)
  return typeof v === 'string' ? v.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '').trim().slice(0, max) : '';
}

const orNull = (s: string): string | null => (s === '' ? null : s);

/** "power tools, site-A ,  fragile" -> ['power tools', 'site-A', 'fragile'] (deduped, max 20). */
export function parseLabels(raw: unknown): string[] {
  const text = Array.isArray(raw) ? raw.join(',') : typeof raw === 'string' ? raw : '';
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of text.split(/[,;\n]/)) {
    const label = part.replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, 40);
    const key = label.toLowerCase();
    if (label && !seen.has(key)) {
      seen.add(key);
      out.push(label);
    }
    if (out.length >= 20) break;
  }
  return out;
}

function optionalDate(body: Record<string, any>, key: string): string | null | 'invalid' {
  const v = str(body, key, 10);
  if (!v) return null;
  return isIsoDate(v) ? v : 'invalid';
}

function condition(body: Record<string, any>, key: string): AssetCondition | null {
  const v = str(body, key, 20).toUpperCase();
  return (ASSET_CONDITIONS as readonly string[]).includes(v) ? (v as AssetCondition) : null;
}

export function parseAssetForm(body: Record<string, any>): ParseResult<AssetInput> {
  const name = str(body, 'assetName');
  if (!name) return { ok: false, error: 'Asset name is required.' };

  const ownership = str(body, 'ownership', 10) === 'CLIENT' ? 'CLIENT' : 'TENANT';
  const clientId = ownership === 'CLIENT' ? orNull(str(body, 'clientId', 64)) : null;
  const pendingClientName = ownership === 'CLIENT' && !clientId ? orNull(str(body, 'pendingClientName')) : null;
  if (ownership === 'CLIENT' && !clientId && !pendingClientName) {
    return { ok: false, error: 'Choose the client who issued this asset, or enter their name if they are not in the system yet.' };
  }
  const pendingClientEmail = pendingClientName ? orNull(str(body, 'pendingClientEmail').toLowerCase()) : null;
  if (pendingClientEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(pendingClientEmail)) {
    return { ok: false, error: "Enter a valid email for the client, or leave it empty." };
  }

  const dates: Record<string, string | null> = {};
  for (const [key, label] of [
    ['receivedDate', 'date received'],
    ['expectedReturnDate', 'expected return date'],
    ['purchaseDate', 'purchase date'],
  ] as const) {
    const d = optionalDate(body, key);
    if (d === 'invalid') return { ok: false, error: `Enter a valid ${label}.` };
    dates[key] = d;
  }
  if (dates.receivedDate && dates.expectedReturnDate && dates.expectedReturnDate < dates.receivedDate) {
    return { ok: false, error: 'The expected return date cannot be before the date received.' };
  }

  let purchaseCost: number | null = null;
  const costRaw = str(body, 'purchaseCost', 32);
  if (ownership === 'TENANT' && costRaw) {
    const n = Number(costRaw);
    if (!Number.isFinite(n) || n < 0 || n > 1_000_000_000_000) return { ok: false, error: 'Enter a valid purchase cost.' };
    purchaseCost = Math.round(n * 100) / 100;
  }

  const autoTag = ['on', 'true', '1'].includes(str(body, 'autoTag', 8).toLowerCase());
  const isClient = ownership === 'CLIENT';

  return {
    ok: true,
    value: {
      name,
      assetTag: orNull(str(body, 'assetTag', 100)),
      autoTag,
      serialNumber: orNull(str(body, 'serialNumber', 150)),
      modelName: orNull(str(body, 'modelName', 150)),
      manufacturer: orNull(str(body, 'manufacturer', 150)),
      category: orNull(str(body, 'assetCategory', 100)),
      description: orNull(str(body, 'assetDescription', 5000)),
      labels: parseLabels(body.labels),
      ownership,
      clientId,
      pendingClientName,
      pendingClientEmail,
      pendingClientPhone: pendingClientName ? orNull(str(body, 'pendingClientPhone', 50)) : null,
      pendingClientKraPin: pendingClientName ? orNull(str(body, 'pendingClientKraPin', 50).toUpperCase()) : null,
      receivedFrom: isClient ? orNull(str(body, 'receivedFrom')) : null,
      receivedDate: isClient ? dates.receivedDate : null,
      receivedCondition: isClient ? condition(body, 'receivedCondition') : null,
      receivedNotes: isClient ? orNull(str(body, 'receivedNotes', 2000)) : null,
      expectedReturnDate: isClient ? dates.expectedReturnDate : null,
      purchaseDate: isClient ? null : dates.purchaseDate,
      purchaseCost,
      supplier: isClient ? null : orNull(str(body, 'supplier')),
      projectId: orNull(str(body, 'projectId', 64)),
    },
  };
}

/** Next generated tag after the highest existing PREFIX-number tag. */
export function nextAssetTag(existingMax: number | null, prefix = 'AST-'): string {
  const n = (existingMax || 0) + 1;
  return `${prefix}${String(n).padStart(4, '0')}`;
}
