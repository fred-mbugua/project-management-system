// ══════════════════════════════════════════════════════════════════════
// Project Asset Service
// Equipment used on projects: owned by the tenant or issued by a client,
// assigned to projects and people, optionally costed as a project expense.
// ══════════════════════════════════════════════════════════════════════

import { Asset, AssetModel } from '../models/asset.model';
import { ExpenseModel } from '../models/expense.model';
import { isAssignedProjectsOnly } from '../middleware/rbac';
import {
  ASSET_CONDITION_LABELS,
  ASSET_CONDITIONS,
  ASSET_STATUS_LABELS,
  ASSET_STATUSES,
  AssetCondition,
  AssetStatus,
  MANUAL_ASSET_STATUSES,
  nextAssetTag,
  parseAssetForm,
} from '../utils/assetForm';
import { isIsoDate } from '../utils/expensePeriods';
import { ExpenseService, canTouchRecord, checkProjectAccess, todayIso } from './expense.service';

export const ASSET_TAG_PREFIX = 'AST-';

type Fail = { status: 'VALIDATION_ERROR' | 'NOT_FOUND' | 'FORBIDDEN' | 'LOGIN_REQUIRED'; error?: string };

const truthy = (v: unknown): boolean => ['on', 'true', '1'].includes(String(v ?? '').toLowerCase());
const scopedUserId = (user: any): string | null => (user && isAssignedProjectsOnly(user) ? user.id : null);

function condition(v: unknown): AssetCondition | null {
  const s = String(v ?? '').toUpperCase();
  return (ASSET_CONDITIONS as readonly string[]).includes(s) ? (s as AssetCondition) : null;
}

function dateOrToday(v: unknown): string | null {
  const s = typeof v === 'string' ? v.trim() : '';
  if (!s) return todayIso();
  return isIsoDate(s) ? s : null;
}

/** Start date of the asset's open assignment, if any. */
async function openAssignmentStart(assetId: string, tenantId: string): Promise<string | null> {
  const open = (await AssetModel.listAssignments(assetId, tenantId)).find((h) => !h.assignedTo);
  return open ? open.assignedFrom : null;
}

export class AssetService {
  static labels() {
    return {
      assetStatuses: ASSET_STATUSES,
      manualStatuses: MANUAL_ASSET_STATUSES,
      assetStatusLabels: ASSET_STATUS_LABELS,
      assetConditions: ASSET_CONDITIONS,
      assetConditionLabels: ASSET_CONDITION_LABELS,
    };
  }

  /** Data for the create/edit form. */
  static async formData(user: any, tenantId: string) {
    const [projects, clients, users, categories] = await Promise.all([
      ExpenseModel.findSelectableProjects(tenantId, scopedUserId(user)),
      AssetModel.listClients(tenantId),
      AssetModel.listAssignableUsers(tenantId),
      AssetModel.listCategories(tenantId),
    ]);
    return {
      projects,
      clients,
      users,
      assetCategories: categories,
      today: todayIso(),
      ...this.labels(),
      ...ExpenseService.formOptions(),
    };
  }

  static async list(params: {
    user: any;
    tenantId: string;
    search?: string;
    ownership?: string;
    status?: string;
    projectId?: string;
    clientId?: string;
    label?: string;
    limit: number;
    offset: number;
  }) {
    const filters = {
      tenantId: params.tenantId,
      scopedUserId: scopedUserId(params.user),
      search: params.search || undefined,
      ownership: params.ownership,
      status: (ASSET_STATUSES as readonly string[]).includes(params.status || '') ? params.status : undefined,
      projectId: params.projectId || undefined,
      clientId: params.clientId || undefined,
      label: params.label || undefined,
    };
    const [page, stats, projects, clients, labels] = await Promise.all([
      AssetModel.findPaginated({ ...filters, limit: params.limit, offset: params.offset }),
      AssetModel.getStats(params.tenantId, filters.scopedUserId),
      ExpenseModel.findSelectableProjects(params.tenantId, filters.scopedUserId),
      AssetModel.listClients(params.tenantId),
      AssetModel.listLabels(params.tenantId),
    ]);
    return { assets: page.rows, total: page.total, stats, projects, clients, assetLabels: labels, ...this.labels() };
  }

  /** Validate tag/serial uniqueness; returns an error message or null. */
  private static async checkDuplicates(tenantId: string, tag: string | null, serial: string | null, excludeId: string | null): Promise<string | null> {
    if (tag) {
      const dup = await AssetModel.findDuplicate(tenantId, 'asset_tag', tag, excludeId);
      if (dup) return `Asset tag "${tag}" is already used by "${dup.name}".`;
    }
    if (serial) {
      const dup = await AssetModel.findDuplicate(tenantId, 'serial_number', serial, excludeId);
      if (dup) return `Serial number "${serial}" is already registered to "${dup.name}".`;
    }
    return null;
  }

  private static async checkClient(tenantId: string, clientId: string | null): Promise<string | null> {
    if (clientId && !(await AssetModel.clientBelongsToTenant(clientId, tenantId))) return 'The selected client was not found.';
    return null;
  }

  /** Body for the optional expense: the asset form's cost fields plus asset context. */
  private static expenseBody(body: Record<string, any>, asset: { name: string; assetTag: string | null; projectId: string | null; supplier: string | null }) {
    return {
      ...body,
      description: asset.assetTag ? `${asset.name} (${asset.assetTag})` : asset.name,
      category: 'EQUIPMENT',
      projectId: asset.projectId || '',
      vendor: asset.supplier || '',
      notes: '',
    };
  }

  static async create(params: { user: any; tenantId?: string; body: Record<string, any> }): Promise<
    | { status: 'OK'; asset: Asset; expenseRecorded: boolean; expenseError?: string }
    | Fail
  > {
    const tenantId = params.tenantId;
    if (!tenantId) return { status: 'LOGIN_REQUIRED' };
    const parsed = parseAssetForm(params.body);
    if (!parsed.ok) return { status: 'VALIDATION_ERROR', error: parsed.error };
    const input = parsed.value;

    // Scoped users must place new assets on one of their projects.
    const projectError = await checkProjectAccess(params.user, tenantId, input.projectId);
    if (projectError) return { status: 'VALIDATION_ERROR', error: projectError };
    const clientError = await this.checkClient(tenantId, input.clientId);
    if (clientError) return { status: 'VALIDATION_ERROR', error: clientError };
    const dupError = await this.checkDuplicates(tenantId, input.assetTag, input.serialNumber, null);
    if (dupError) return { status: 'VALIDATION_ERROR', error: dupError };

    const recordExpense = truthy(params.body.recordExpense);
    if (recordExpense) {
      const expError = ExpenseService.validateExpenseBody(this.expenseBody(params.body, input));
      if (expError) return { status: 'VALIDATION_ERROR', error: `Expense: ${expError}` };
    }

    // Generate a tag when asked and none was typed; retry if another request took the number.
    let asset: Asset | null = null;
    for (let attempt = 0; attempt < 3 && !asset; attempt++) {
      const assetTag =
        input.assetTag || (input.autoTag ? nextAssetTag(await AssetModel.maxTagNumber(tenantId, ASSET_TAG_PREFIX), ASSET_TAG_PREFIX) : null);
      try {
        asset = await AssetModel.create(tenantId, params.user?.id || null, { ...input, assetTag, status: 'AVAILABLE' });
      } catch (err: any) {
        if (err?.code === '23505' && !input.assetTag && input.autoTag) continue;
        if (err?.code === '23505') return { status: 'VALIDATION_ERROR', error: 'That asset tag or serial number is already registered.' };
        throw err;
      }
    }
    if (!asset) return { status: 'VALIDATION_ERROR', error: 'Could not generate a unique asset tag. Please enter one.' };

    if (input.projectId) {
      const from = (input.ownership === 'CLIENT' && input.receivedDate) || todayIso();
      const userId = String(params.body.assignedUserId || '').trim() || null;
      const validUser = userId && (await AssetModel.userBelongsToTenant(userId, tenantId)) ? userId : null;
      await AssetModel.assign({
        assetId: asset.id,
        tenantId,
        projectId: input.projectId,
        userId: validUser,
        from,
        conditionOut: input.receivedCondition,
        notes: null,
        createdById: params.user?.id || null,
      });
      asset = (await AssetModel.findByIdForTenant(asset.id, tenantId)) as Asset;
    }

    let expenseRecorded = false;
    let expenseError: string | undefined;
    if (recordExpense) {
      const outcome = await ExpenseService.createExpense({
        user: params.user,
        tenantId,
        body: this.expenseBody(params.body, { ...input, assetTag: asset.assetTag }),
        assetId: asset.id,
      });
      expenseRecorded = outcome.status === 'OK';
      if (outcome.status !== 'OK') expenseError = outcome.error || 'The expense could not be recorded.';
    }
    return { status: 'OK', asset, expenseRecorded, expenseError };
  }

  static async getForEdit(params: { user: any; tenantId?: string; assetId: string }) {
    if (!params.tenantId) return { status: 'NOT_FOUND' as const };
    const asset = await AssetModel.findByIdForTenant(params.assetId, params.tenantId);
    if (!asset) return { status: 'NOT_FOUND' as const };
    if (!(await canTouchRecord(params.user, asset.projectId))) return { status: 'FORBIDDEN' as const };
    return { status: 'OK' as const, asset, ...(await this.formData(params.user, params.tenantId)) };
  }

  static async update(params: { user: any; tenantId?: string; assetId: string; body: Record<string, any> }): Promise<{ status: 'OK'; asset: Asset } | Fail> {
    if (!params.tenantId) return { status: 'NOT_FOUND' };
    const existing = await AssetModel.findByIdForTenant(params.assetId, params.tenantId);
    if (!existing) return { status: 'NOT_FOUND' };
    if (!(await canTouchRecord(params.user, existing.projectId))) return { status: 'FORBIDDEN' };

    const parsed = parseAssetForm(params.body);
    if (!parsed.ok) return { status: 'VALIDATION_ERROR', error: parsed.error };
    const input = parsed.value;
    const clientError = await this.checkClient(params.tenantId, input.clientId);
    if (clientError) return { status: 'VALIDATION_ERROR', error: clientError };
    const dupError = await this.checkDuplicates(params.tenantId, input.assetTag, input.serialNumber, existing.id);
    if (dupError) return { status: 'VALIDATION_ERROR', error: dupError };

    // In-use and returned states change only through their own actions.
    let status: AssetStatus = existing.status;
    const requested = String(params.body.status || '') as AssetStatus;
    if (existing.status !== 'ASSIGNED' && existing.status !== 'RETURNED_TO_CLIENT' && MANUAL_ASSET_STATUSES.includes(requested)) {
      status = requested;
    }
    try {
      const updated = await AssetModel.update(existing.id, params.tenantId, { ...input, assetTag: input.assetTag || existing.assetTag, status });
      if (!updated) return { status: 'NOT_FOUND' };
      return { status: 'OK', asset: updated };
    } catch (err: any) {
      if (err?.code === '23505') return { status: 'VALIDATION_ERROR', error: 'That asset tag or serial number is already registered.' };
      throw err;
    }
  }

  static async getDetail(params: { user: any; tenantId?: string; assetId: string }) {
    if (!params.tenantId) return { status: 'NOT_FOUND' as const };
    const asset = await AssetModel.findByIdForTenant(params.assetId, params.tenantId);
    if (!asset) return { status: 'NOT_FOUND' as const };
    if (!(await canTouchRecord(params.user, asset.projectId))) return { status: 'FORBIDDEN' as const };
    const [assignments, expenses, projects, users] = await Promise.all([
      AssetModel.listAssignments(asset.id, params.tenantId),
      ExpenseModel.findByAsset(asset.id, params.tenantId),
      ExpenseModel.findSelectableProjects(params.tenantId, scopedUserId(params.user)),
      AssetModel.listAssignableUsers(params.tenantId),
    ]);
    return {
      status: 'OK' as const,
      asset,
      assignments,
      expenses,
      projects,
      users,
      today: todayIso(),
      ...this.labels(),
      ...ExpenseService.formOptions(),
    };
  }

  /** Hand the asset to a project and/or team member. */
  static async assign(params: { user: any; tenantId?: string; assetId: string; body: Record<string, any> }): Promise<{ status: 'OK'; asset: Asset } | Fail> {
    if (!params.tenantId) return { status: 'NOT_FOUND' };
    const asset = await AssetModel.findByIdForTenant(params.assetId, params.tenantId);
    if (!asset) return { status: 'NOT_FOUND' };
    if (!(await canTouchRecord(params.user, asset.projectId))) return { status: 'FORBIDDEN' };
    if (['RETURNED_TO_CLIENT', 'RETIRED', 'LOST_DAMAGED'].includes(asset.status)) {
      return { status: 'VALIDATION_ERROR', error: `This asset is ${ASSET_STATUS_LABELS[asset.status].toLowerCase()} and cannot be assigned.` };
    }

    const projectId = String(params.body.projectId || '').trim() || null;
    const userId = String(params.body.assignedUserId || '').trim() || null;
    if (!projectId && !userId) return { status: 'VALIDATION_ERROR', error: 'Choose a project, a team member, or both.' };
    const projectError = await checkProjectAccess(params.user, params.tenantId, projectId);
    if (projectError) return { status: 'VALIDATION_ERROR', error: projectError };
    if (userId && !(await AssetModel.userBelongsToTenant(userId, params.tenantId))) {
      return { status: 'VALIDATION_ERROR', error: 'The selected team member was not found.' };
    }
    const from = dateOrToday(params.body.from);
    if (!from) return { status: 'VALIDATION_ERROR', error: 'Enter a valid date.' };
    const openFrom = await openAssignmentStart(asset.id, params.tenantId);
    if (openFrom && from < openFrom) {
      return { status: 'VALIDATION_ERROR', error: `It has been on its current assignment since ${openFrom}; choose that date or later.` };
    }

    await AssetModel.assign({
      assetId: asset.id,
      tenantId: params.tenantId,
      projectId,
      userId,
      from,
      conditionOut: condition(params.body.conditionOut),
      notes: String(params.body.notes || '').trim().slice(0, 2000) || null,
      createdById: params.user?.id || null,
    });
    return { status: 'OK', asset };
  }

  /** Bring the asset back from its project/person (it becomes available). */
  static async release(params: { user: any; tenantId?: string; assetId: string; body: Record<string, any> }): Promise<{ status: 'OK'; asset: Asset } | Fail> {
    if (!params.tenantId) return { status: 'NOT_FOUND' };
    const asset = await AssetModel.findByIdForTenant(params.assetId, params.tenantId);
    if (!asset) return { status: 'NOT_FOUND' };
    if (!(await canTouchRecord(params.user, asset.projectId))) return { status: 'FORBIDDEN' };
    if (asset.status !== 'ASSIGNED') return { status: 'VALIDATION_ERROR', error: 'This asset is not currently in use.' };
    const on = dateOrToday(params.body.on);
    if (!on) return { status: 'VALIDATION_ERROR', error: 'Enter a valid date.' };
    const openFrom = await openAssignmentStart(asset.id, params.tenantId);
    if (openFrom && on < openFrom) {
      return { status: 'VALIDATION_ERROR', error: `It was assigned on ${openFrom}; it cannot come back before that.` };
    }
    await AssetModel.release({ assetId: asset.id, tenantId: params.tenantId, on, conditionIn: condition(params.body.conditionIn), finalStatus: 'AVAILABLE' });
    return { status: 'OK', asset };
  }

  /** Record handing a client's equipment back to them. */
  static async returnToClient(params: { user: any; tenantId?: string; assetId: string; body: Record<string, any> }): Promise<{ status: 'OK'; asset: Asset } | Fail> {
    if (!params.tenantId) return { status: 'NOT_FOUND' };
    const asset = await AssetModel.findByIdForTenant(params.assetId, params.tenantId);
    if (!asset) return { status: 'NOT_FOUND' };
    if (!(await canTouchRecord(params.user, asset.projectId))) return { status: 'FORBIDDEN' };
    if (asset.ownership !== 'CLIENT') return { status: 'VALIDATION_ERROR', error: 'Only client-issued assets are returned to a client.' };
    if (asset.status === 'RETURNED_TO_CLIENT') return { status: 'VALIDATION_ERROR', error: 'This asset has already been returned.' };
    const on = dateOrToday(params.body.on);
    if (!on) return { status: 'VALIDATION_ERROR', error: 'Enter a valid return date.' };
    if (asset.receivedDate && on < asset.receivedDate) {
      return { status: 'VALIDATION_ERROR', error: 'The return date cannot be before the date it was received.' };
    }
    await AssetModel.release({
      assetId: asset.id,
      tenantId: params.tenantId,
      on,
      conditionIn: condition(params.body.conditionIn),
      finalStatus: 'RETURNED_TO_CLIENT',
      returnedTo: String(params.body.returnedTo || '').trim().slice(0, 255) || null,
      returnedNotes: String(params.body.returnedNotes || '').trim().slice(0, 2000) || null,
    });
    return { status: 'OK', asset };
  }

  static async delete(params: { user: any; tenantId?: string; assetId: string }): Promise<{ status: 'OK'; asset: Asset } | Fail> {
    if (!params.tenantId) return { status: 'NOT_FOUND' };
    const asset = await AssetModel.findByIdForTenant(params.assetId, params.tenantId);
    if (!asset) return { status: 'NOT_FOUND' };
    if (!(await canTouchRecord(params.user, asset.projectId))) return { status: 'FORBIDDEN' };
    if (asset.status === 'ASSIGNED') {
      return { status: 'VALIDATION_ERROR', error: 'Bring this asset back from its project before deleting it.' };
    }
    await AssetModel.delete(asset.id, params.tenantId);
    return { status: 'OK', asset };
  }

  // ── Client and project views ──────────────────────────────────────

  static async forClient(clientId: string, tenantId: string) {
    const [assets, possibleMatches] = await Promise.all([
      AssetModel.findByClient(clientId, tenantId),
      AssetModel.findPossibleMatches(clientId, tenantId),
    ]);
    return { clientAssets: assets, possibleAssetMatches: possibleMatches, ...this.labels() };
  }

  static async linkToClient(params: { tenantId?: string; clientId: string; assetIds: unknown }): Promise<number> {
    if (!params.tenantId) return 0;
    const ids = (Array.isArray(params.assetIds) ? params.assetIds : params.assetIds ? [params.assetIds] : [])
      .map((v) => String(v))
      .filter((v) => /^[A-Za-z0-9-]{1,64}$/.test(v))
      .slice(0, 500);
    return AssetModel.linkToClient(ids, params.clientId, params.tenantId);
  }

  /** What a client portal user may see: their own equipment on the project, without internal fields. */
  static async clientEquipmentOnProject(projectId: string, tenantId: string | null, clientId: string | null) {
    if (!tenantId || !clientId) return [];
    const assets = await AssetModel.findByProject(projectId, tenantId);
    return assets
      .filter((a) => a.ownership === 'CLIENT' && a.clientId === clientId)
      .map((a) => ({
        name: a.name,
        assetTag: a.assetTag,
        serialNumber: a.serialNumber,
        modelName: a.modelName,
        receivedDate: a.receivedDate,
        receivedCondition: a.receivedCondition ? ASSET_CONDITION_LABELS[a.receivedCondition] : null,
        expectedReturnDate: a.expectedReturnDate,
        status: ASSET_STATUS_LABELS[a.status],
      }));
  }

  static async forProject(projectId: string, tenantId: string) {
    return { projectAssets: await AssetModel.findByProject(projectId, tenantId), ...this.labels() };
  }
}

export default AssetService;
