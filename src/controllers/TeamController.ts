// ══════════════════════════════════════════════════════════════════════
// Team Controller (Thin HTTP Layer)
// ══════════════════════════════════════════════════════════════════════

import { Request, Response, NextFunction } from 'express';
import { UserRole, AuditAction } from '../models/types';
import { TeamService, MODULE_LIST } from '../services/team.service';
import { DEFAULT_ROLE_PERMISSIONS } from '../middleware/rbac';
import { extractPaginationParams, calculatePagination } from '../utils/pagination';
import { formatKES } from '../utils/taxCalculator';
import { ActionLogService } from '../services/actionLog.service';
import logger from '../utils/logger';

const teamLogger = logger.child('TeamController');

export { MODULE_LIST };

export class TeamController {
  index = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const tenantId = req.tenantId;
      const isSuper = req.user?.role === UserRole.SUPER_ADMIN;
      const params = extractPaginationParams(req, 10);

      const { members, total, payouts } = await TeamService.listTeamMembers({
        isSuper,
        tenantId,
        search: params.search,
        startDate: params.startDate || undefined,
        endDate: params.endDate || undefined,
        role: (req.query.role as string) || undefined,
        limit: params.limit,
        offset: params.offset,
      });

      const pagination = calculatePagination(total, params, req);

      res.render('pages/team/index', {
        title: 'Team directory',
        members,
        payouts,
        pagination,
        filters: { ...params, role: req.query.role },
        formatKES,
      });
    } catch (error) {
      teamLogger.error('Failed to list team members', { error: String(error) });
      next(error);
    }
  };

  showNew = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const check = await TeamService.checkCanAddMember(req.tenantId);
      if (!check.allowed) {
        req.flash('error', check.message || 'Team member limit reached for your subscription package.');
        res.redirect('/team');
        return;
      }

      res.render('pages/team/new', {
        title: 'Invite team member',
        roles: [
          UserRole.PROJECT_MANAGER,
          UserRole.ACCOUNTANT,
          UserRole.TEAM_MEMBER,
          UserRole.CLIENT_PORTAL,
        ],
        defaultRolePermissions: DEFAULT_ROLE_PERMISSIONS,
        modules: MODULE_LIST,
      });
    } catch (error) {
      next(error);
    }
  };

  create = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const tenantId = req.tenantId;
      if (!tenantId) {
        res.redirect('/auth/login');
        return;
      }

      const result = await TeamService.createMember(tenantId, req.body);
      if (!result.success || !result.user) {
        req.flash('error', result.error || 'Failed to add team member.');
        res.redirect('/team/new');
        return;
      }

      await ActionLogService.record(req, {
        action: AuditAction.CREATE,
        entityType: 'user',
        entityId: result.user.id,
        description: `Created new team member ${result.user.firstName} ${result.user.lastName} (${result.chosenRole}) with scope ${result.assignedScope}`,
      });

      req.flash('success', `Team member ${result.user.firstName} ${result.user.lastName} added successfully.`);
      res.redirect('/team');
    } catch (error) {
      teamLogger.error('Failed to create team member', { error: String(error) });
      next(error);
    }
  };

  showEdit = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const id = String(req.params.id);
      const isSuper = req.user?.role === UserRole.SUPER_ADMIN;

      const data = await TeamService.getMemberForEdit(id, req.tenantId, isSuper);
      if (!data) {
        req.flash('error', 'Team member not found.');
        res.redirect('/team');
        return;
      }

      res.render('pages/team/edit', {
        title: `Edit ${data.targetUser.firstName} ${data.targetUser.lastName}`,
        targetUser: data.targetUser,
        permissions: data.permissions,
        roles: [
          UserRole.TENANT_OWNER,
          UserRole.PROJECT_MANAGER,
          UserRole.ACCOUNTANT,
          UserRole.TEAM_MEMBER,
          UserRole.CLIENT_PORTAL,
        ],
        defaultRolePermissions: data.defaultRolePermissions,
        modules: MODULE_LIST,
      });
    } catch (error) {
      teamLogger.error('Failed to load edit team member page', { error: String(error) });
      next(error);
    }
  };

  update = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const id = String(req.params.id);
      const isSuper = req.user?.role === UserRole.SUPER_ADMIN;

      const result = await TeamService.updateMember(id, req.tenantId, isSuper, req.body);
      if (!result.success) {
        req.flash('error', result.error || 'Failed to update team member.');
        res.redirect(result.notFound ? '/team' : `/team/${id}/edit`);
        return;
      }

      await ActionLogService.record(req, {
        action: AuditAction.UPDATE,
        entityType: 'user_permissions',
        entityId: id,
        description: `Updated profile, project scope (${result.assignedScope}), and permissions for ${result.firstName} ${result.lastName}`,
      });

      req.flash('success', `Team member ${result.firstName} ${result.lastName} updated successfully.`);
      res.redirect('/team');
    } catch (error) {
      teamLogger.error('Failed to update team member', { error: String(error) });
      next(error);
    }
  };

  toggleStatus = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const id = String(req.params.id);
      const isSuper = req.user?.role === UserRole.SUPER_ADMIN;

      const result = await TeamService.toggleMemberStatus(id, req.user?.id, req.tenantId, isSuper);
      if (!result.success || !result.existingUser) {
        req.flash('error', result.error || 'Team member not found.');
        res.redirect('/team');
        return;
      }

      await ActionLogService.record(req, {
        action: AuditAction.UPDATE,
        entityType: 'user_status',
        entityId: id,
        description: `Toggled status of user ${result.existingUser.firstName} ${result.existingUser.lastName} to ${result.newStatus ? 'Active' : 'Inactive'}`,
      });

      req.flash('success', `Team member ${result.existingUser.firstName} is now ${result.newStatus ? 'active' : 'inactive'}.`);
      res.redirect('/team');
    } catch (error) {
      teamLogger.error('Failed to toggle team member status', { error: String(error) });
      next(error);
    }
  };
}

export default new TeamController();
