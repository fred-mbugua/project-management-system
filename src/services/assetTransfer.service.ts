// ══════════════════════════════════════════════════════════════════════
// Asset Import & Export
// Export: CSV / Excel / PDF of the filtered register, with the same column
// headers as the import template, so an export can be edited and re-imported.
// Import: upload -> validated preview (nothing saved) -> confirm -> one
// transaction. Every value is re-validated with the same rules as the form.
// ══════════════════════════════════════════════════════════════════════

import { Asset, AssetImportModel, AssetModel } from '../models/asset.model';
import { ExpenseModel } from '../models/expense.model';
import { isAssignedProjectsOnly } from '../middleware/rbac';
import {
  ASSET_CONDITION_LABELS,
  ASSET_CONDITIONS,
  ASSET_STATUS_LABELS,
  AssetInput,
  AssetStatus,
  MANUAL_ASSET_STATUSES,
  nextAssetTag,
  parseAssetForm,
} from '../utils/assetForm';
import { buildCsv, buildPdf, buildXlsx, ReportColumn, ReportMeta } from '../utils/reportExport';
import { ImportColumn, normaliseHeader, parseFlexibleDate, readImportFile } from '../utils/spreadsheetImport';
import { ASSET_TAG_PREFIX } from './asset.service';
import { todayIso } from './expense.service';

// ── Columns shared by the template, the export and the import ─────────

export const ASSET_IMPORT_COLUMNS: ImportColumn[] = [
  { key: 'name', header: 'Name', aliases: ['asset', 'asset name', 'item'], required: true },
  { key: 'assetTag', header: 'Asset tag', aliases: ['tag', 'tag no', 'asset tag no', 'asset no', 'asset number'] },
  { key: 'serialNumber', header: 'Serial number', aliases: ['serial', 'serial no', 's/n', 'sn'] },
  { key: 'modelName', header: 'Model', aliases: ['model name', 'model number', 'model no'] },
  { key: 'manufacturer', header: 'Manufacturer', aliases: ['brand', 'make'] },
  { key: 'category', header: 'Category' },
  { key: 'labels', header: 'Labels', aliases: ['tags list'] },
  { key: 'description', header: 'Description', aliases: ['details', 'notes'] },
  { key: 'ownership', header: 'Ownership', aliases: ['owner', 'owned by'] },
  { key: 'clientName', header: 'Client name', aliases: ['client'] },
  { key: 'clientEmail', header: 'Client email' },
  { key: 'clientPhone', header: 'Client phone' },
  { key: 'clientKraPin', header: 'Client KRA PIN', aliases: ['kra pin', 'client pin'] },
  { key: 'receivedFrom', header: 'Handed over by', aliases: ['received from'] },
  { key: 'receivedDate', header: 'Date received', aliases: ['received date', 'received on'], type: 'date' },
  { key: 'receivedCondition', header: 'Condition received', aliases: ['condition'] },
  { key: 'expectedReturnDate', header: 'Expected return', aliases: ['expected return date', 'return by'], type: 'date' },
  { key: 'purchaseDate', header: 'Purchase date', type: 'date' },
  { key: 'purchaseCost', header: 'Purchase cost', aliases: ['cost'], type: 'number' },
  { key: 'supplier', header: 'Supplier', aliases: ['vendor'] },
  { key: 'projectCode', header: 'Project code', aliases: ['project'] },
  { key: 'status', header: 'Status' },
];

type Row = Record<string, string>;

export interface ImportPreviewRow {
  rowNumber: number;
  action: 'create' | 'update' | 'skip' | 'error';
  messages: string[];
  name: string;
  assetTag: string | null;
  serialNumber: string | null;
  owner: string;
  projectCode: string | null;
  matchId?: string;
  /** Validated body for parseAssetForm (re-parsed at confirm time). */
  body?: Record<string, string>;
  status?: AssetStatus | null;
}

export interface ImportOptions {
  onDuplicate: 'skip' | 'update';
  autoTag: boolean;
}

const lower = (s: string | null | undefined): string => (s || '').trim().toLowerCase();

function matchCondition(v: string): string | null | 'invalid' {
  if (!v) return null;
  const n = normaliseHeader(v);
  const hit = ASSET_CONDITIONS.find((c) => normaliseHeader(c) === n || normaliseHeader(ASSET_CONDITION_LABELS[c]) === n);
  return hit || 'invalid';
}

function matchStatus(v: string): AssetStatus | null | 'invalid' {
  if (!v) return null;
  const n = normaliseHeader(v);
  const hit = (Object.keys(ASSET_STATUS_LABELS) as AssetStatus[]).find(
    (s) => normaliseHeader(s) === n || normaliseHeader(ASSET_STATUS_LABELS[s]) === n
  );
  if (!hit) return 'invalid';
  // In-use comes from a project code; returns are recorded in the app
  if (hit === 'ASSIGNED') return null;
  return MANUAL_ASSET_STATUSES.includes(hit) ? hit : 'invalid';
}

function matchOwnership(v: string): 'TENANT' | 'CLIENT' | 'invalid' {
  const n = normaliseHeader(v);
  if (!n || ['ours', 'our', 'company', 'ourcompany', 'tenant', 'internal', 'own', 'owned'].includes(n)) return 'TENANT';
  if (n.includes('client') || n === 'customer') return 'CLIENT';
  return 'invalid';
}

export class AssetTransferService {
  // ── Export ───────────────────────────────────────────────────────────

  private static exportColumns(): ReportColumn<Asset>[] {
    const text = (header: string, value: (a: Asset) => string | null | undefined, pdfWidth = 1, pdfHidden = false): ReportColumn<Asset> => ({
      header, type: 'text', value, pdfWidth, pdfHidden, xlsxWidth: Math.max(12, header.length + 4),
    });
    const isClient = (a: Asset) => a.ownership === 'CLIENT';
    return [
      text('Name', (a) => a.name, 2),
      text('Asset tag', (a) => a.assetTag, 1.1),
      text('Serial number', (a) => a.serialNumber, 1.2),
      text('Model', (a) => a.modelName, 1),
      text('Manufacturer', (a) => a.manufacturer, 1, true),
      text('Category', (a) => a.category, 1, true),
      text('Labels', (a) => (a.labels || []).join(', '), 1, true),
      text('Description', (a) => a.description, 1, true),
      text('Ownership', (a) => (isClient(a) ? 'Client' : 'Ours'), 0.7),
      text('Client name', (a) => (isClient(a) ? a.clientName || a.pendingClientName : ''), 1.4),
      text('Client email', (a) => (isClient(a) && !a.clientId ? a.pendingClientEmail : ''), 1, true),
      text('Client phone', (a) => (isClient(a) && !a.clientId ? a.pendingClientPhone : ''), 1, true),
      text('Client KRA PIN', (a) => (isClient(a) && !a.clientId ? a.pendingClientKraPin : ''), 1, true),
      text('Handed over by', (a) => a.receivedFrom, 1, true),
      text('Date received', (a) => a.receivedDate, 0.9),
      text('Condition received', (a) => (a.receivedCondition ? ASSET_CONDITION_LABELS[a.receivedCondition] : ''), 1, true),
      text('Expected return', (a) => a.expectedReturnDate, 0.9, true),
      text('Purchase date', (a) => a.purchaseDate, 1, true),
      { header: 'Purchase cost', type: 'money', value: (a) => a.purchaseCost, pdfHidden: true, xlsxWidth: 14 },
      text('Supplier', (a) => a.supplier, 1, true),
      text('Project code', (a) => a.projectCode, 0.8),
      text('Status', (a) => ASSET_STATUS_LABELS[a.status], 1),
      // Export-only (ignored on import)
      text('Held by', (a) => a.assignedUserName, 1),
      text('Returned on', (a) => a.returnedDate, 0.9, true),
      text('Returned to', (a) => a.returnedTo, 1, true),
    ];
  }

  static async export(params: {
    user: any;
    tenantId: string;
    tenantName?: string;
    format: string;
    filters: { search?: string; ownership?: string; status?: string; projectId?: string; clientId?: string; label?: string };
  }): Promise<{ buffer: Buffer; contentType: string; fileName: string; count: number }> {
    const scoped = params.user && isAssignedProjectsOnly(params.user) ? params.user.id : null;
    const assets = await AssetModel.findForExport({ tenantId: params.tenantId, scopedUserId: scoped, ...params.filters });
    const columns = this.exportColumns();
    const stamp = todayIso();
    const f = params.filters;
    const meta: ReportMeta = {
      title: `Asset register${params.tenantName ? ' - ' + params.tenantName : ''}`,
      subtitle: 'Equipment used on projects',
      filters: [
        ['Search', f.search || 'Any'],
        ['Owner', f.ownership === 'CLIENT' ? 'Client-issued' : f.ownership === 'TENANT' ? 'Our company' : 'All'],
        ['Status', f.status ? ASSET_STATUS_LABELS[f.status as AssetStatus] || f.status : 'All'],
        ['Label', f.label || 'All'],
      ],
      totals: [
        ['Assets', String(assets.length)],
        ['In use', String(assets.filter((a) => a.status === 'ASSIGNED').length)],
        ['Client-issued', String(assets.filter((a) => a.ownership === 'CLIENT').length)],
      ],
    };
    if (params.format === 'xlsx') {
      return {
        buffer: buildXlsx(columns, assets, meta, 'Assets'),
        contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        fileName: `assets-${stamp}.xlsx`,
        count: assets.length,
      };
    }
    if (params.format === 'pdf') {
      return { buffer: await buildPdf(columns, assets, meta), contentType: 'application/pdf', fileName: `assets-${stamp}.pdf`, count: assets.length };
    }
    return { buffer: buildCsv(columns, assets), contentType: 'text/csv; charset=utf-8', fileName: `assets-${stamp}.csv`, count: assets.length };
  }

  /** Blank template (CSV or Excel) with the import headers and two example rows. */
  static template(format: string): { buffer: Buffer; contentType: string; fileName: string } {
    type Sample = Record<string, string>;
    const samples: Sample[] = [
      { name: 'Honda generator 2.2kVA', assetTag: 'AST-0101', serialNumber: 'EAAJ-1234567', modelName: 'EU22i', manufacturer: 'Honda', category: 'Power', labels: 'site-A, outdoor', ownership: 'Ours', purchaseDate: '2026-01-15', purchaseCost: '185000', supplier: 'Power Hire Ltd', projectCode: '', status: 'Available' },
      { name: 'Client server rack', serialNumber: 'DL-77881', modelName: 'PowerEdge R650', manufacturer: 'Dell', category: 'IT hardware', ownership: 'Client', clientName: 'Kenya Power', clientEmail: 'it@example.com', receivedFrom: 'J. Otieno', receivedDate: '2026-02-01', receivedCondition: 'Good', expectedReturnDate: '2026-06-30', projectCode: '' },
    ];
    const columns: ReportColumn<Sample>[] = ASSET_IMPORT_COLUMNS.map((c) => ({ header: c.header + (c.required ? ' *' : ''), type: 'text', value: (r) => r[c.key] || '' }));
    if (format === 'xlsx') {
      const meta: ReportMeta = {
        title: 'Asset import template',
        subtitle: 'Fill in the Assets sheet. Name is required; everything else is optional.',
        filters: [
          ['Ownership', 'Ours or Client'],
          ['Dates', 'YYYY-MM-DD or DD/MM/YYYY'],
          ['Condition', ASSET_CONDITIONS.map((c) => ASSET_CONDITION_LABELS[c]).join(', ')],
          ['Status', MANUAL_ASSET_STATUSES.map((s) => ASSET_STATUS_LABELS[s]).join(', ')],
          ['Project code', 'Puts the asset on that project (in use)'],
          ['Client name', 'Matched to an existing client, or kept until the client is added'],
        ],
        totals: [],
      };
      return {
        buffer: buildXlsx(columns, samples, meta, 'Assets'),
        contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        fileName: 'asset-import-template.xlsx',
      };
    }
    return { buffer: buildCsv(columns, samples), contentType: 'text/csv; charset=utf-8', fileName: 'asset-import-template.csv' };
  }

  // ── Import ───────────────────────────────────────────────────────────

  /** Turn one spreadsheet row into a form body, or a list of problems. */
  private static rowToBody(
    r: Row,
    ctx: {
      projectsByCode: Map<string, string>;
      clients: Array<{ id: string; name: string; email: string | null; kraPin: string | null }>;
      clientNameCounts: Map<string, number>;
    }
  ): { body?: Record<string, string>; status?: AssetStatus | null; errors: string[]; owner: string } {
    const errors: string[] = [];
    const ownership = matchOwnership(r.ownership || '');
    if (ownership === 'invalid') errors.push(`Ownership "${r.ownership}" should be "Ours" or "Client".`);
    const body: Record<string, string> = {
      assetName: r.name || '',
      assetTag: r.assetTag || '',
      serialNumber: r.serialNumber || '',
      modelName: r.modelName || '',
      manufacturer: r.manufacturer || '',
      assetCategory: r.category || '',
      labels: r.labels || '',
      assetDescription: r.description || '',
      ownership: ownership === 'CLIENT' ? 'CLIENT' : 'TENANT',
      receivedFrom: r.receivedFrom || '',
      supplier: r.supplier || '',
    };

    for (const [key, label] of [['receivedDate', 'Date received'], ['expectedReturnDate', 'Expected return'], ['purchaseDate', 'Purchase date']] as const) {
      const d = parseFlexibleDate(r[key] || '');
      if (d === 'invalid') errors.push(`${label} "${r[key]}" is not a date (use YYYY-MM-DD or DD/MM/YYYY).`);
      else body[key] = d || '';
    }
    const cond = matchCondition(r.receivedCondition || '');
    if (cond === 'invalid') errors.push(`Condition "${r.receivedCondition}" should be one of ${ASSET_CONDITIONS.map((c) => ASSET_CONDITION_LABELS[c]).join(', ')}.`);
    else body.receivedCondition = cond || '';

    const cost = (r.purchaseCost || '').replace(/[,\s]/g, '').replace(/^(KES|KSH|USD)/i, '');
    if (cost && !/^\d+(\.\d+)?$/.test(cost)) errors.push(`Purchase cost "${r.purchaseCost}" is not a number.`);
    else body.purchaseCost = cost;

    if (r.projectCode) {
      const pid = ctx.projectsByCode.get(lower(r.projectCode));
      if (!pid) errors.push(`Project code "${r.projectCode}" was not found.`);
      else body.projectId = pid;
    }

    const status = matchStatus(r.status || '');
    if (status === 'invalid') errors.push(`Status "${r.status}" can be ${MANUAL_ASSET_STATUSES.map((s) => ASSET_STATUS_LABELS[s]).join(', ')} (returns are recorded in the app).`);

    let owner = 'Ours';
    if (body.ownership === 'CLIENT') {
      const email = lower(r.clientEmail);
      const pin = lower(r.clientKraPin);
      const nameKey = normaliseHeader(r.clientName || '');
      const match =
        (email && ctx.clients.find((c) => lower(c.email) === email)) ||
        (pin && ctx.clients.find((c) => lower(c.kraPin) === pin)) ||
        (nameKey && ctx.clientNameCounts.get(nameKey) === 1 && ctx.clients.find((c) => normaliseHeader(c.name) === nameKey)) ||
        null;
      if (match) {
        body.clientId = match.id;
        owner = `Client: ${match.name}`;
      } else {
        body.pendingClientName = r.clientName || '';
        body.pendingClientEmail = r.clientEmail || '';
        body.pendingClientPhone = r.clientPhone || '';
        body.pendingClientKraPin = r.clientKraPin || '';
        owner = r.clientName ? `Client: ${r.clientName} (not in system yet)` : 'Client: (missing)';
      }
    }
    return { body, status: status === 'invalid' ? null : status, errors, owner };
  }

  /** Read and validate an upload; stores a preview and returns its id. Nothing is imported yet. */
  static async preview(params: {
    user: any;
    tenantId: string;
    fileName: string;
    buffer: Buffer | undefined;
    options: ImportOptions;
  }): Promise<{ status: 'OK'; importId: string } | { status: 'VALIDATION_ERROR'; error: string }> {
    const read = readImportFile(params.fileName, params.buffer, ASSET_IMPORT_COLUMNS);
    if (!read.ok) return { status: 'VALIDATION_ERROR', error: read.error || 'The file could not be read.' };
    if (!read.records.length) return { status: 'VALIDATION_ERROR', error: 'The file has a header row but no assets.' };

    const scoped = params.user && isAssignedProjectsOnly(params.user) ? params.user.id : null;
    const [projects, clients] = await Promise.all([
      ExpenseModel.findSelectableProjects(params.tenantId, scoped),
      AssetModel.listClientsForMatching(params.tenantId),
    ]);
    const projectsByCode = new Map<string, string>(projects.filter((p: any) => p.code).map((p: any) => [lower(p.code), p.id]));
    const clientNameCounts = new Map<string, number>();
    clients.forEach((c) => clientNameCounts.set(normaliseHeader(c.name), (clientNameCounts.get(normaliseHeader(c.name)) || 0) + 1));

    const existing = await AssetModel.findByTagsOrSerials(
      params.tenantId,
      read.records.map((r) => r.values.assetTag).filter(Boolean),
      read.records.map((r) => r.values.serialNumber).filter(Boolean)
    );
    const byTag = new Map(existing.filter((e) => e.assetTag).map((e) => [lower(e.assetTag), e]));
    const bySerial = new Map(existing.filter((e) => e.serialNumber).map((e) => [lower(e.serialNumber), e]));
    const seenTags = new Map<string, number>();
    const seenSerials = new Map<string, number>();

    const rows: ImportPreviewRow[] = read.records.map(({ rowNumber, values }) => {
      const conv = this.rowToBody(values, { projectsByCode, clients, clientNameCounts });
      const messages = [...conv.errors];
      const parsed = conv.body ? parseAssetForm(conv.body) : null;
      if (parsed && !parsed.ok) messages.push(parsed.error);
      if (scoped && !conv.body?.projectId) messages.push('Give a project code: you can only add assets to your assigned projects.');

      const tag = lower(values.assetTag);
      const serial = lower(values.serialNumber);
      if (tag && seenTags.has(tag)) messages.push(`Asset tag is repeated (row ${seenTags.get(tag)}).`);
      if (serial && seenSerials.has(serial)) messages.push(`Serial number is repeated (row ${seenSerials.get(serial)}).`);
      if (tag) seenTags.set(tag, rowNumber);
      if (serial) seenSerials.set(serial, rowNumber);

      const tagHit = tag ? byTag.get(tag) : undefined;
      const serialHit = serial ? bySerial.get(serial) : undefined;
      if (tagHit && serialHit && tagHit.id !== serialHit.id) {
        messages.push(`The tag matches "${tagHit.name}" but the serial matches "${serialHit.name}".`);
      }
      const match = tagHit || serialHit;

      const base = {
        rowNumber,
        name: values.name || '',
        assetTag: values.assetTag || null,
        serialNumber: values.serialNumber || null,
        owner: conv.owner,
        projectCode: values.projectCode || null,
      };
      if (messages.length) return { ...base, action: 'error' as const, messages };
      if (match) {
        if (params.options.onDuplicate === 'update') {
          if (match.status === 'RETURNED_TO_CLIENT') {
            return { ...base, action: 'skip' as const, messages: [`"${match.name}" was returned to its client; it is left unchanged.`], matchId: match.id };
          }
          return { ...base, action: 'update' as const, messages: [`Updates "${match.name}".`], matchId: match.id, body: conv.body, status: conv.status };
        }
        return { ...base, action: 'skip' as const, messages: [`Already registered as "${match.name}".`], matchId: match.id };
      }
      return { ...base, action: 'create' as const, messages: [], body: conv.body, status: conv.status };
    });

    const extra = read.truncated ? [`Only the first ${read.records.length} rows were read.`] : [];
    const importId = await AssetImportModel.create(params.tenantId, params.user?.id || null, params.fileName, rows, {
      ...params.options,
      notes: [...extra, ...(read.unknownHeaders.length ? [`Columns ignored: ${read.unknownHeaders.slice(0, 10).join(', ')}`] : [])],
    });
    return { status: 'OK', importId };
  }

  static async getPreview(params: { user: any; tenantId: string; importId: string }) {
    const rec = await AssetImportModel.find(params.importId, params.tenantId, params.user?.id || null);
    if (!rec) return null;
    const rows = rec.rows as ImportPreviewRow[];
    const count = (a: ImportPreviewRow['action']) => rows.filter((r) => r.action === a).length;
    return {
      id: rec.id,
      fileName: rec.file_name,
      status: rec.status,
      options: rec.options,
      result: rec.result,
      rows,
      counts: { create: count('create'), update: count('update'), skip: count('skip'), error: count('error') },
    };
  }

  /**
   * Import the previewed rows in one transaction. Rows are validated again,
   * so a preview cannot be used to bypass the form rules.
   */
  static async confirm(params: { user: any; tenantId: string; importId: string }): Promise<
    { status: 'OK'; created: number; updated: number } | { status: 'NOT_FOUND' | 'VALIDATION_ERROR'; error?: string }
  > {
    const rec = await AssetImportModel.find(params.importId, params.tenantId, params.user?.id || null);
    if (!rec) return { status: 'NOT_FOUND' };
    if (rec.status !== 'PREVIEW') return { status: 'VALIDATION_ERROR', error: 'This import has already been completed.' };
    const rows = (rec.rows as ImportPreviewRow[]).filter((r) => r.action === 'create' || r.action === 'update');
    if (!rows.length) return { status: 'VALIDATION_ERROR', error: 'There are no valid rows to import.' };
    const options = rec.options as ImportOptions;
    const tenantId = params.tenantId;
    const userId = params.user?.id || null;
    const today = todayIso();

    try {
      const outcome = await AssetModel.transaction(async (client) => {
        // Claim the preview first so a double submit imports once.
        if (!(await AssetImportModel.markDone(rec.id, { startedAt: new Date().toISOString() }, client))) {
          throw Object.assign(new Error('already done'), { code: 'IMPORT_DONE' });
        }
        let nextTagNumber = options.autoTag ? await AssetModel.maxTagNumber(tenantId, ASSET_TAG_PREFIX, client) : 0;
        let created = 0;
        let updated = 0;
        for (const row of rows) {
          const parsed = parseAssetForm(row.body || {});
          if (!parsed.ok) throw Object.assign(new Error(`Row ${row.rowNumber}: ${parsed.error}`), { code: 'ROW_INVALID' });
          const input: AssetInput = parsed.value;
          if (input.clientId && !(await AssetModel.clientBelongsToTenant(input.clientId, tenantId, client))) input.clientId = null;

          if (row.action === 'update' && row.matchId) {
            const current = await AssetModel.findByIdForTenant(row.matchId, tenantId, client);
            if (!current) continue;
            const keepStatus = current.status === 'ASSIGNED' || current.status === 'RETURNED_TO_CLIENT';
            await AssetModel.update(current.id, tenantId, {
              ...input,
              assetTag: input.assetTag || current.assetTag,
              status: keepStatus ? current.status : row.status || current.status,
            }, client);
            updated++;
            continue;
          }

          let assetTag = input.assetTag;
          if (!assetTag && options.autoTag) {
            nextTagNumber += 1;
            assetTag = nextAssetTag(nextTagNumber - 1, ASSET_TAG_PREFIX);
          }
          const asset = await AssetModel.create(tenantId, userId, { ...input, assetTag, status: row.status || 'AVAILABLE' }, client);
          if (input.projectId) {
            await AssetModel.assign({
              assetId: asset.id,
              tenantId,
              projectId: input.projectId,
              userId: null,
              from: (input.ownership === 'CLIENT' && input.receivedDate) || today,
              conditionOut: input.receivedCondition,
              notes: 'Imported',
              createdById: userId,
            }, client);
          }
          created++;
        }
        await AssetImportModel.setResult(rec.id, { created, updated }, client);
        return { created, updated };
      });
      return { status: 'OK', ...outcome };
    } catch (err: any) {
      if (err?.code === 'IMPORT_DONE') return { status: 'VALIDATION_ERROR', error: 'This import has already been completed.' };
      if (err?.code === 'ROW_INVALID') return { status: 'VALIDATION_ERROR', error: err.message };
      if (err?.code === '23505') {
        return { status: 'VALIDATION_ERROR', error: 'Another asset with the same tag or serial number was added meanwhile. Upload the file again to refresh the preview.' };
      }
      throw err;
    }
  }
}

export default AssetTransferService;
