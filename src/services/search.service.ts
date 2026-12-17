// ══════════════════════════════════════════════════════════════════════
// Global Search Service
// Powers the top-bar search. Each module is searched through the same
// model query as its own list page, with the same tenant, permission and
// assigned-project scoping, so search never shows a record the user could
// not already open.
// ══════════════════════════════════════════════════════════════════════

import {
  ClientModel,
  ExpenseModel,
  InvoiceModel,
  MaintenanceModel,
  ProjectModel,
  QuotationModel,
  TenantModel,
  UserModel,
} from '../models';
import { AssetModel } from '../models/asset.model';
import { ProjectParticipantModel } from '../models/projectCollaboration.model';
import { UserModulePermissions, UserRole } from '../models/types';
import { hasModulePermission, isAssignedProjectsOnly } from '../middleware/rbac';
import { formatCurrency } from '../utils/currencies';
import logger from '../utils/logger';

const searchLogger = logger.child('SearchService');

export const SEARCH_MIN_LENGTH = 2;
export const SEARCH_MAX_LENGTH = 100;

/** Modules a pay-per-document workspace can open (same list as the sidebar). */
const PAY_PER_DOC_MODULES: Array<keyof UserModulePermissions> = ['invoices', 'quotations', 'clients'];

export interface SearchItem {
  title: string;
  subtitle: string;
  status: string | null;
  url: string;
}

export interface SearchGroup {
  key: string;
  label: string;
  icon: string;
  total: number;
  viewAllUrl: string;
  items: SearchItem[];
}

export interface SearchParams {
  user: any;
  tenantId?: string;
  term: unknown;
  limit: number;
  payPerDoc?: boolean;
  /** Expired workspaces are view-only: edit pages redirect to billing. */
  readOnly?: boolean;
}

interface Source {
  key: string;
  label: string;
  icon: string;
  viewAllUrl: string;
  run: () => Promise<{ rows: any[]; total: number }>;
  toItem: (row: any) => SearchItem;
}

function join(...parts: unknown[]): string {
  return parts.map((p) => String(p ?? '').trim()).filter(Boolean).join(' · ');
}

export function normalizeSearchTerm(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value.replace(/\0/g, '').replace(/\s+/g, ' ').trim().slice(0, SEARCH_MAX_LENGTH).trim();
}

export class SearchService {
  static async search(params: SearchParams): Promise<{ term: string; groups: SearchGroup[]; total: number; failed: boolean }> {
    const term = normalizeSearchTerm(params.term);
    if (!params.user || term.length < SEARCH_MIN_LENGTH) return { term, groups: [], total: 0, failed: false };

    const sources = this.sourcesFor({ ...params, term });
    const settled = await Promise.allSettled(sources.map((s) => s.run()));

    let failed = false;
    const groups: SearchGroup[] = [];
    settled.forEach((res, i) => {
      const source = sources[i];
      if (res.status === 'rejected') {
        // One broken module must not take the whole search down.
        failed = true;
        searchLogger.error('Search source failed', { source: source.key, error: String(res.reason) });
        return;
      }
      if (!res.value.rows.length) return;
      groups.push({
        key: source.key,
        label: source.label,
        icon: source.icon,
        total: res.value.total,
        viewAllUrl: source.viewAllUrl,
        items: res.value.rows.map(source.toItem),
      });
    });

    return { term, groups, total: groups.reduce((n, g) => n + g.total, 0), failed };
  }

  private static sourcesFor(params: SearchParams & { term: string }): Source[] {
    const { user, term, limit } = params;
    const isSuper = user.role === UserRole.SUPER_ADMIN;
    const isClient = user.role === UserRole.CLIENT_PORTAL;
    const sources: Source[] = [];
    const q = encodeURIComponent(term);

    // Never fall through to an unscoped query: only platform admins search without a tenant.
    if (isSuper || params.tenantId) {
      const tenantId = isSuper ? null : (params.tenantId as string);
      const scopedUserId = isAssignedProjectsOnly(user) ? String(user.id) : null;
      const page = { search: term, limit, offset: 0 };

      const can = (mod: keyof UserModulePermissions) => {
        if (isClient && mod === 'projects') return false;
        if (params.payPerDoc && !PAY_PER_DOC_MODULES.includes(mod)) return false;
        return hasModulePermission(user, mod, 'view');
      };
      // These modules have no read-only detail page: open the edit form, or the filtered list without edit rights.
      const editOrList = (mod: keyof UserModulePermissions, base: string, id: string, listTerm: string) =>
        hasModulePermission(user, mod, 'manage') && !params.readOnly
          ? `${base}/${encodeURIComponent(id)}/edit`
          : `${base}?q=${encodeURIComponent(listTerm)}`;

      if (isSuper) {
        sources.push({
          key: 'organizations', label: 'Organizations', icon: 'uil-building', viewAllUrl: `/admin/tenants?q=${q}`,
          run: () => TenantModel.findPaginatedAdmin(page),
          toItem: (r) => ({ title: r.name, subtitle: join(r.email, r.city), status: null, url: `/admin/tenants?q=${encodeURIComponent(r.name)}` }),
        });
      }
      if (can('projects')) {
        sources.push({
          key: 'projects', label: 'Projects', icon: 'uil-folder', viewAllUrl: `/projects?q=${q}`,
          run: () => ProjectModel.findPaginatedWithCounts({ tenantId, scopedUserId, ...page }),
          toItem: (r) => ({ title: r.name, subtitle: join(r.code, r.client_name), status: r.status, url: `/projects/${r.id}` }),
        });
      }
      if (can('clients')) {
        sources.push({
          key: 'clients', label: 'Clients', icon: 'uil-user-square', viewAllUrl: `/clients?q=${q}`,
          run: () => ClientModel.findPaginatedWithCounts({ tenantId, ...page }),
          toItem: (r) => ({ title: r.name, subtitle: join(r.contact_person, r.email, r.phone), status: null, url: editOrList('clients', '/clients', r.id, r.name) }),
        });
      }
      if (can('invoices')) {
        sources.push({
          key: 'invoices', label: 'Invoices', icon: 'uil-receipt', viewAllUrl: `/invoices?q=${q}`,
          run: () => InvoiceModel.findPaginated({ tenantId, scopedUserId, ...page }),
          toItem: (r) => ({ title: join(r.invoice_number, r.title), subtitle: join(r.client_name, formatCurrency(r.total_amount, r.currency)), status: r.status, url: `/invoices/${r.id}` }),
        });
      }
      if (can('quotations')) {
        sources.push({
          key: 'quotations', label: 'Quotations', icon: 'uil-file-alt', viewAllUrl: `/quotations?q=${q}`,
          run: () => QuotationModel.findPaginated({ tenantId, scopedUserId, ...page }),
          toItem: (r) => ({ title: join(r.quotation_number, r.title), subtitle: join(r.client_name, formatCurrency(r.total_amount, r.currency)), status: r.status, url: `/quotations/${r.id}` }),
        });
      }
      if (can('expenses')) {
        sources.push({
          key: 'expenses', label: 'Expenses', icon: 'uil-money-withdraw', viewAllUrl: `/expenses?q=${q}`,
          run: () => ExpenseModel.findPaginated({ tenantId, scopedUserId, ...page }),
          toItem: (r) => ({ title: r.description, subtitle: join(r.vendor, r.project_name, formatCurrency(r.amount, 'KES')), status: null, url: editOrList('expenses', '/expenses', r.id, r.description) }),
        });
      }
      // The asset register always belongs to one workspace.
      if (can('projects') && params.tenantId) {
        const assetTenantId = params.tenantId;
        sources.push({
          key: 'assets', label: 'Assets', icon: 'uil-box', viewAllUrl: `/assets?q=${q}`,
          run: () => AssetModel.findPaginated({ tenantId: assetTenantId, scopedUserId, ...page }),
          toItem: (r) => ({ title: r.name, subtitle: join(r.assetTag, r.serialNumber, r.projectName), status: r.status, url: `/assets/${r.id}` }),
        });
      }
      if (can('maintenance')) {
        sources.push({
          key: 'maintenance', label: 'Maintenance', icon: 'uil-wrench', viewAllUrl: `/maintenance?q=${q}`,
          run: () => MaintenanceModel.findPaginatedWithInvoices({ tenantId, scopedUserId, ...page }),
          toItem: (r) => ({ title: r.title, subtitle: join(r.client_name, r.project_name), status: r.status, url: editOrList('maintenance', '/maintenance', r.id, r.title) }),
        });
      }
      if (can('team')) {
        sources.push({
          key: 'team', label: 'Team', icon: 'uil-users-alt', viewAllUrl: `/team?q=${q}`,
          run: () => UserModel.findTeamPaginated({ tenantId, ...page }),
          toItem: (r) => ({ title: join(`${r.first_name || ''} ${r.last_name || ''}`), subtitle: r.email, status: null, url: editOrList('team', '/team', r.id, r.email) }),
        });
      }
    }

    // Projects shared by other organizations, and the only projects clients and guests have.
    if (!isSuper) {
      const needle = term.toLowerCase();
      sources.push({
        key: 'shared', label: 'Shared projects', icon: 'uil-share-alt', viewAllUrl: '/workspace',
        run: async () => {
          const rows = (await ProjectParticipantModel.listSharedProjectsForUser(String(user.id))).filter((r) =>
            [r.name, r.code, r.tenant_name].some((v) => String(v ?? '').toLowerCase().includes(needle))
          );
          return { rows: rows.slice(0, limit), total: rows.length };
        },
        toItem: (r) => ({ title: r.name, subtitle: join(r.code, r.tenant_name), status: r.status, url: `/workspace/projects/${r.id}` }),
      });
    }

    return sources;
  }
}

export default SearchService;
