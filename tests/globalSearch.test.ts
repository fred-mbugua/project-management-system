// Global search: permission, tenant and plan scoping. Models are mocked, so no database is needed.

const page = () => jest.fn().mockResolvedValue({ rows: [], total: 0 });
jest.mock('../src/models', () => ({
  ClientModel: { findPaginatedWithCounts: jest.fn() },
  ExpenseModel: { findPaginated: jest.fn() },
  InvoiceModel: { findPaginated: jest.fn() },
  MaintenanceModel: { findPaginatedWithInvoices: jest.fn() },
  ProjectModel: { findPaginatedWithCounts: jest.fn() },
  QuotationModel: { findPaginated: jest.fn() },
  TenantModel: { findPaginatedAdmin: jest.fn() },
  UserModel: { findTeamPaginated: jest.fn() },
}));
jest.mock('../src/models/asset.model', () => ({ AssetModel: { findPaginated: jest.fn() } }));
jest.mock('../src/models/projectCollaboration.model', () => ({
  ProjectParticipantModel: { listSharedProjectsForUser: jest.fn() },
}));

import * as models from '../src/models';
import { AssetModel } from '../src/models/asset.model';
import { ProjectParticipantModel } from '../src/models/projectCollaboration.model';
import { SearchService, normalizeSearchTerm } from '../src/services/search.service';
import { TenantService } from '../src/services/tenant.service';

const M = models as any;
const queries: Record<string, jest.Mock> = {
  clients: M.ClientModel.findPaginatedWithCounts,
  expenses: M.ExpenseModel.findPaginated,
  invoices: M.InvoiceModel.findPaginated,
  maintenance: M.MaintenanceModel.findPaginatedWithInvoices,
  projects: M.ProjectModel.findPaginatedWithCounts,
  quotations: M.QuotationModel.findPaginated,
  organizations: M.TenantModel.findPaginatedAdmin,
  team: M.UserModel.findTeamPaginated,
  assets: AssetModel.findPaginated as jest.Mock,
};
const shared = ProjectParticipantModel.listSharedProjectsForUser as jest.Mock;
const called = () => Object.keys(queries).filter((k) => queries[k].mock.calls.length).sort();
const user = (role: string, extra = {}) => ({ id: 'u1', tenantId: 't1', role, projectScope: 'ALL', ...extra });

beforeEach(() => {
  Object.values(queries).forEach((q) => q.mockReset().mockImplementation(page()));
  shared.mockReset().mockResolvedValue([]);
});

describe('SearchService', () => {
  it('normalizes the term', () => {
    expect(normalizeSearchTerm('  a \n b\0 ')).toBe('a b');
    expect(normalizeSearchTerm(['x'])).toBe('');
    expect(normalizeSearchTerm('x'.repeat(500))).toHaveLength(100);
  });

  it('does not query for short terms', async () => {
    await SearchService.search({ user: user('TENANT_OWNER'), tenantId: 't1', term: 'a', limit: 4 });
    expect(called()).toEqual([]);
    expect(shared).not.toHaveBeenCalled();
  });

  it('scopes every query of an owner to their tenant', async () => {
    await SearchService.search({ user: user('TENANT_OWNER'), tenantId: 't1', term: 'bii', limit: 4 });
    expect(called()).toEqual(['assets', 'clients', 'expenses', 'invoices', 'maintenance', 'projects', 'quotations', 'team']);
    called().forEach((k) => expect(queries[k].mock.calls[0][0]).toMatchObject({ tenantId: 't1', search: 'bii', limit: 4 }));
  });

  it('never runs tenant queries without a tenant', async () => {
    shared.mockResolvedValue([
      { id: 'p1', name: 'Biitrust site', code: 'P1', tenant_name: 'Acme', status: 'PLANNING' },
      { id: 'p2', name: 'Other', code: 'P2', tenant_name: 'Acme', status: 'PLANNING' },
    ]);
    const res = await SearchService.search({ user: user('TEAM_MEMBER', { tenantId: null }), term: 'BIITRUST', limit: 4 });
    expect(called()).toEqual([]);
    expect(res.groups.map((g) => g.key)).toEqual(['shared']);
    expect(res.groups[0].items.map((i) => i.url)).toEqual(['/workspace/projects/p1']);
  });

  it('respects module permissions and assigned-project scope', async () => {
    const permissions = { projects: 'view', invoices: 'none', quotations: 'none', clients: 'none', expenses: 'view', maintenance: 'none', team: 'none' };
    await SearchService.search({ user: user('TEAM_MEMBER', { projectScope: 'ASSIGNED', permissions }), tenantId: 't1', term: 'bii', limit: 4 });
    expect(called()).toEqual(['assets', 'expenses', 'projects']);
    called().forEach((k) => expect(queries[k].mock.calls[0][0].scopedUserId).toBe('u1'));
  });

  it('keeps the project and asset registers away from client accounts', async () => {
    await SearchService.search({ user: user('CLIENT_PORTAL', { projectScope: 'ASSIGNED' }), tenantId: 't1', term: 'bii', limit: 4 });
    expect(called()).not.toContain('projects');
    expect(called()).not.toContain('assets');
  });

  it('limits pay-per-document workspaces to their modules', async () => {
    await SearchService.search({ user: user('TENANT_OWNER'), tenantId: 't1', term: 'bii', limit: 4, payPerDoc: true });
    expect(called()).toEqual(['clients', 'invoices', 'quotations']);
    expect(TenantService.isAllowedInPayPerDocMode('/search/suggest?q=bii')).toBe(true);
  });

  it('links to the list instead of the edit form when the workspace is view-only', async () => {
    queries.clients.mockResolvedValue({ rows: [{ id: 'c1', name: 'A & B' }], total: 1 });
    const base = { user: user('TENANT_OWNER'), tenantId: 't1', term: 'a &', limit: 4 };
    expect((await SearchService.search(base)).groups[0].items[0].url).toBe('/clients/c1/edit');
    expect((await SearchService.search({ ...base, readOnly: true })).groups[0].items[0].url).toBe('/clients?q=A%20%26%20B');
  });

  it('still returns other results when one module fails', async () => {
    queries.invoices.mockRejectedValue(new Error('boom'));
    queries.projects.mockResolvedValue({ rows: [{ id: 'p1', name: 'Bii', code: 'P1', status: 'PLANNING' }], total: 9 });
    const res = await SearchService.search({ user: user('TENANT_OWNER'), tenantId: 't1', term: 'bii', limit: 4 });
    expect(res).toMatchObject({ failed: true, total: 9 });
    expect(res.groups.map((g) => g.key)).toEqual(['projects']);
  });
});
