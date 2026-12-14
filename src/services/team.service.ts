// ══════════════════════════════════════════════════════════════════════
// Team Management & Permissions Service
// ══════════════════════════════════════════════════════════════════════

import bcrypt from 'bcryptjs';
import { UserModel } from '../models/user.model';
import { SubscriptionModel } from '../models/subscription.model';
import { UserRole, ProjectScope, UserModulePermissions } from '../models/types';
import { DEFAULT_ROLE_PERMISSIONS, resolveUserPermissions } from '../middleware/rbac';

export const MODULE_LIST: Array<{ key: keyof UserModulePermissions; label: string; description: string }> = [
  { key: 'projects', label: 'Projects & Tasks', description: 'Projects, tasks, team assignment, Gantt & Kanban' },
  { key: 'calendar', label: 'Calendar & Schedule', description: 'Project deadlines, tasks, and company calendar' },
  { key: 'maintenance', label: 'Maintenance & AMC', description: 'Annual contracts, recurring billing, visit schedules' },
  { key: 'quotations', label: 'Quotations & Estimates', description: 'Generate, convert to invoice, PDF export' },
  { key: 'invoices', label: 'Invoices & Payments', description: 'Billing, PDF downloads, M-Pesa & manual payments' },
  { key: 'expenses', label: 'Expenses & Petty Cash', description: 'Expense tracking, receipts, project cost allocation' },
  { key: 'accounting', label: 'Accounting & Reports', description: 'Income statements, balance sheets, profit & loss' },
  { key: 'team', label: 'Team & Permissions', description: 'Team directory, rates, and user access management' },
  { key: 'clients', label: 'Client Directory', description: 'Client CRM, contacts, portal accounts' },
  { key: 'settings', label: 'Company Settings', description: 'Branding, M-Pesa, bank accounts, and configurations' },
  { key: 'audit_logs', label: 'Audit Trail & Logs', description: 'Security audit logs and system activity tracking' },
];

const VALID_PERM_LEVELS = ['none', 'view', 'manage'];

function sanitizePermissionsInput(
  inputPermissions: Record<string, any> | undefined,
  role: UserRole,
  fallbackValue: 'none' | undefined
): UserModulePermissions | undefined {
  if (!inputPermissions || typeof inputPermissions !== 'object') return undefined;
  const keys: Array<keyof UserModulePermissions> = [
    'projects',
    'calendar',
    'maintenance',
    'quotations',
    'invoices',
    'expenses',
    'accounting',
    'team',
    'clients',
    'settings',
    'audit_logs',
  ];
  const partialPerms: Partial<UserModulePermissions> = {};
  for (const k of keys) {
    partialPerms[k] = VALID_PERM_LEVELS.includes(inputPermissions[k])
      ? inputPermissions[k]
      : fallbackValue;
  }
  return resolveUserPermissions(role, partialPerms);
}

export class TeamService {
  static async listTeamMembers(params: {
    isSuper: boolean;
    tenantId?: string;
    search?: string;
    startDate?: string;
    endDate?: string;
    role?: string;
    limit: number;
    offset: number;
  }) {
    const filterTenantId = params.tenantId && !params.isSuper ? params.tenantId : null;
    const [paginated, payouts] = await Promise.all([
      UserModel.findTeamPaginated({
        tenantId: filterTenantId,
        search: params.search,
        startDate: params.startDate,
        endDate: params.endDate,
        role: params.role,
        limit: params.limit,
        offset: params.offset,
      }),
      UserModel.findRecentTeamPayouts(params.tenantId || 'none'),
    ]);

    return {
      members: paginated.rows,
      total: paginated.total,
      payouts,
    };
  }

  static async checkCanAddMember(tenantId?: string): Promise<{ allowed: boolean; message?: string }> {
    if (!tenantId) return { allowed: true };
    const limitCheck = await SubscriptionModel.checkTenantResourceLimit(tenantId, 'users');
    return {
      allowed: limitCheck.allowed,
      message: limitCheck.message || 'Team member limit reached for your subscription package.',
    };
  }

  static async createMember(
    tenantId: string,
    body: Record<string, any>
  ): Promise<{ success: boolean; error?: string; user?: any; chosenRole?: UserRole; assignedScope?: ProjectScope }> {
    const limitCheck = await SubscriptionModel.checkTenantResourceLimit(tenantId, 'users');
    if (!limitCheck.allowed) {
      return {
        success: false,
        error: limitCheck.message || 'Team member limit reached for your subscription package.',
      };
    }

    const {
      firstName,
      lastName,
      email,
      phone,
      role,
      hourlyRate,
      mpesaNumber,
      password,
      projectScope,
      permissions: inputPermissions,
    } = body;

    if (!firstName || !lastName || !email || !password) {
      return {
        success: false,
        error: 'First name, last name, email, and temporary password are required.',
      };
    }

    const existing = await UserModel.findByEmail(email);
    if (existing) {
      return { success: false, error: `A user with email ${email} already exists.` };
    }

    const passwordHash = await bcrypt.hash(password, 10);
    const chosenRole = (role as UserRole) || UserRole.TEAM_MEMBER;
    const assignedScope: ProjectScope = projectScope === 'ASSIGNED' ? 'ASSIGNED' : 'ALL';
    const fullPermissions = sanitizePermissionsInput(inputPermissions, chosenRole, undefined);

    const newUser = await UserModel.create({
      tenantId,
      firstName,
      lastName,
      email,
      phone: phone || null,
      role: chosenRole,
      hourlyRate: hourlyRate ? parseFloat(hourlyRate) : null,
      mpesaNumber: mpesaNumber || null,
      passwordHash,
      projectScope: assignedScope,
      permissions: fullPermissions,
    });

    return { success: true, user: newUser, chosenRole, assignedScope };
  }

  static async getMemberForEdit(id: string, tenantId: string | undefined, isSuper: boolean) {
    const targetUser = await UserModel.findById(id);
    if (!targetUser || (!isSuper && targetUser.tenantId !== tenantId)) {
      return null;
    }
    const resolvedPerms = resolveUserPermissions(targetUser.role, targetUser.permissions);
    return {
      targetUser,
      permissions: resolvedPerms,
      defaultRolePermissions: DEFAULT_ROLE_PERMISSIONS,
    };
  }

  static async updateMember(
    id: string,
    tenantId: string | undefined,
    isSuper: boolean,
    body: Record<string, any>
  ): Promise<{ success: boolean; notFound?: boolean; error?: string; firstName?: string; lastName?: string; assignedScope?: ProjectScope }> {
    const existingUser = await UserModel.findById(id);
    if (!existingUser || (!isSuper && existingUser.tenantId !== tenantId)) {
      return { success: false, notFound: true, error: 'Team member not found.' };
    }

    const {
      firstName,
      lastName,
      phone,
      role,
      hourlyRate,
      mpesaNumber,
      projectScope,
      isActive,
      permissions: inputPermissions,
    } = body;

    if (!firstName || !lastName) {
      return { success: false, error: 'First name and last name are required.' };
    }

    const effectiveRole = (role as UserRole) || existingUser.role;
    const customPermissions = sanitizePermissionsInput(inputPermissions, effectiveRole, 'none');
    const assignedScope: ProjectScope = projectScope === 'ASSIGNED' ? 'ASSIGNED' : 'ALL';
    const activeState =
      isActive !== undefined
        ? isActive === 'true' || isActive === true || isActive === '1' || isActive === 'on'
        : existingUser.isActive;

    await UserModel.updateTeamMember(id, {
      firstName,
      lastName,
      phone: phone || null,
      role: effectiveRole,
      projectScope: assignedScope,
      permissions: customPermissions,
      hourlyRate: hourlyRate !== '' && hourlyRate != null ? parseFloat(hourlyRate) : null,
      mpesaNumber: mpesaNumber || null,
      isActive: activeState,
    });

    return { success: true, firstName, lastName, assignedScope };
  }

  static async toggleMemberStatus(
    id: string,
    currentUserId: string | undefined,
    tenantId: string | undefined,
    isSuper: boolean
  ): Promise<{ success: boolean; error?: string; existingUser?: any; newStatus?: boolean }> {
    if (id === currentUserId) {
      return { success: false, error: 'You cannot deactivate your own account.' };
    }

    const existingUser = await UserModel.findById(id);
    if (!existingUser || (!isSuper && existingUser.tenantId !== tenantId)) {
      return { success: false, error: 'Team member not found.' };
    }

    const newStatus = await UserModel.toggleActive(id);
    return { success: true, existingUser, newStatus };
  }
}

export default TeamService;
