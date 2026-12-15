// ══════════════════════════════════════════════════════════════════════
// Project Service
// Business logic for project lifecycle, tasks, documents, and team members
// ══════════════════════════════════════════════════════════════════════

import path from 'path';
import {
  ProjectModel,
  TaskModel,
  ClientModel,
  UserModel,
  ProjectStatus,
  TaskPriority,
  TaskStatus,
  UserRole,
} from '../models';
import { SubscriptionModel } from '../models/subscription.model';
import { ProjectParticipantModel } from '../models/projectCollaboration.model';
import storageService from './storage.service';
import { JobQueue } from '../queue/jobQueue';
import { isAssignedProjectsOnly, hasModulePermission } from '../middleware/rbac';
import {
  classifyFile,
  matchesExpectedSignature,
  buildContentDisposition,
  extractTextPreview,
  extractSpreadsheetPreview,
  extractZipEntries,
  extractDocxParagraphs,
} from '../utils/filePreview';

const VALID_PROJECT_STATUSES = new Set<string>(Object.values(ProjectStatus));
const VALID_TASK_STATUSES = new Set<string>(Object.values(TaskStatus));
const VALID_TASK_PRIORITIES = new Set<string>(Object.values(TaskPriority));

const TASK_STATUS_LABELS: Record<string, string> = {
  TODO: 'To do',
  IN_PROGRESS: 'In progress',
  IN_REVIEW: 'In review',
  COMPLETED: 'Completed',
  BLOCKED: 'Blocked',
};

function parseOptionalNonNegativeNumber(raw: unknown): { value: number | null; valid: boolean } {
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    return { value: null, valid: true };
  }
  const num = Number(raw);
  if (!Number.isFinite(num) || num < 0) {
    return { value: null, valid: false };
  }
  return { value: num, valid: true };
}

function parseOptionalDateInput(raw: unknown): { value: Date | null; valid: boolean } {
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    return { value: null, valid: true };
  }
  const d = new Date(String(raw).trim());
  if (Number.isNaN(d.getTime())) {
    return { value: null, valid: false };
  }
  return { value: d, valid: true };
}

export class ProjectService {
  static canMutateTasks(user: any): boolean {
    if (!user) return false;
    if (user.role === UserRole.CLIENT_PORTAL && !hasModulePermission(user, 'projects', 'manage')) {
      return false;
    }
    return true;
  }

  /** Tenant users, plus outside collaborators invited to this project, can own its tasks. */
  static async isAssignableUser(userId: string, projectId: string, tenantId: string): Promise<boolean> {
    if (await UserModel.existsForTenant(userId, tenantId)) return true;
    return ProjectParticipantModel.isAssignableExternalMember(projectId, userId);
  }

  private static dispatchProgress(params: {
    projectId: string;
    taskId?: string | null;
    fromStatus: string | null;
    toStatus: string;
    actorId?: string | null;
  }): void {
    if (params.fromStatus === params.toStatus) return;
    JobQueue.dispatch('notify.projectProgress', {
      projectId: params.projectId,
      taskId: params.taskId || null,
      fromStatus: params.fromStatus,
      toStatus: params.toStatus,
      actorId: params.actorId || null,
    });
  }

  static async verifyProjectAccess(params: {
    user: any;
    tenantId?: string;
    projectId: string;
  }): Promise<{ project: any | null; isSuper: boolean; tenantId: string | undefined; denied: boolean }> {
    const isSuper = params.user?.role === UserRole.SUPER_ADMIN;
    const tenantId = params.tenantId;

    if (!tenantId && !isSuper) {
      return { project: null, isSuper, tenantId, denied: true };
    }

    const project = await ProjectModel.findDetailById(
      params.projectId,
      !isSuper && tenantId ? tenantId : null
    );

    if (!project) {
      return { project: null, isSuper, tenantId, denied: false };
    }

    if (params.user && isAssignedProjectsOnly(params.user)) {
      const assigned = await ProjectModel.isUserAssignedToProject(params.projectId, params.user.id);
      if (!assigned) {
        return { project: null, isSuper, tenantId, denied: true };
      }
    }

    return { project, isSuper, tenantId: project.tenant_id, denied: false };
  }

  static async listProjects(params: {
    user: any;
    tenantId?: string;
    search?: string | null;
    startDate?: string | null;
    endDate?: string | null;
    status?: string | null;
    limit: number;
    offset: number;
  }) {
    const isSuper = params.user?.role === 'SUPER_ADMIN';
    if (!params.tenantId && !isSuper) {
      return { status: 'LOGIN_REQUIRED' as const };
    }

    const scopedUserId =
      params.user && isAssignedProjectsOnly(params.user) ? String(params.user.id) : null;

    const { rows, total } = await ProjectModel.findPaginatedWithCounts({
      tenantId: params.tenantId && !isSuper ? params.tenantId : null,
      scopedUserId,
      search: params.search || undefined,
      startDate: params.startDate || undefined,
      endDate: params.endDate || undefined,
      status: params.status || undefined,
      limit: params.limit,
      offset: params.offset,
    });

    return { status: 'OK' as const, projects: rows, total };
  }

  static async getNewFormData(tenantId?: string) {
    if (tenantId) {
      const limitCheck = await SubscriptionModel.checkTenantResourceLimit(tenantId, 'projects');
      if (!limitCheck.allowed) {
        return {
          status: 'LIMIT_REACHED' as const,
          error: limitCheck.message || 'Project limit reached for your subscription package.',
        };
      }
    }

    const clients = await ClientModel.findActiveRawByTenant(tenantId);
    return { status: 'OK' as const, clients };
  }

  static async createProject(params: { tenantId?: string; body: any }) {
    if (!params.tenantId) {
      return { status: 'LOGIN_REQUIRED' as const };
    }

    const limitCheck = await SubscriptionModel.checkTenantResourceLimit(params.tenantId, 'projects');
    if (!limitCheck.allowed) {
      return {
        status: 'LIMIT_REACHED' as const,
        error: limitCheck.message || 'Project limit reached for your subscription package.',
      };
    }

    const { name, code, clientId, description, budget, startDate, endDate, status } = params.body;
    if (!name || !code) {
      return { status: 'VALIDATION_ERROR' as const, error: 'Project name and project code are required.' };
    }

    const existing = await ProjectModel.findByTenantAndCode(params.tenantId, code);
    if (existing) {
      return {
        status: 'VALIDATION_ERROR' as const,
        error: `A project with code "${code}" already exists.`,
      };
    }

    const project = await ProjectModel.create({
      tenantId: params.tenantId,
      clientId: clientId || null,
      name,
      code,
      description: description || null,
      budget: budget ? parseFloat(budget) : null,
      startDate: startDate ? new Date(startDate) : null,
      endDate: endDate ? new Date(endDate) : null,
      status: status || ProjectStatus.PLANNING,
    });

    return { status: 'OK' as const, project };
  }

  static async getEditFormData(params: { user: any; tenantId?: string; projectId: string }) {
    const access = await this.verifyProjectAccess(params);
    if (access.denied && !params.tenantId && !access.isSuper) {
      return { status: 'LOGIN_REQUIRED' as const };
    }
    if (!access.project) {
      return {
        status: 'NOT_FOUND' as const,
        error: access.denied ? 'You do not have permission to edit this project.' : 'Project not found.',
      };
    }

    const clients = await ClientModel.findForProjectEdit(
      access.project.tenant_id,
      access.project.client_id || null
    );

    return { status: 'OK' as const, project: access.project, clients };
  }

  static async updateProject(params: { user: any; tenantId?: string; projectId: string; body: any }) {
    const access = await this.verifyProjectAccess({
      user: params.user,
      tenantId: params.tenantId,
      projectId: params.projectId,
    });
    if (access.denied && !params.tenantId && !access.isSuper) {
      return { status: 'LOGIN_REQUIRED' as const };
    }
    if (!access.project) {
      return {
        status: 'NOT_FOUND' as const,
        error: access.denied ? 'You do not have permission to edit this project.' : 'Project not found.',
      };
    }

    const existing = access.project;
    const effectiveTenantId: string = existing.tenant_id;
    const { name, code, clientId, description, budget, startDate, endDate, status } = params.body;

    const trimmedName = typeof name === 'string' ? name.trim() : '';
    const trimmedCode = typeof code === 'string' ? code.trim() : '';
    if (!trimmedName || !trimmedCode) {
      return { status: 'VALIDATION_ERROR' as const, error: 'Project name and project code are required.' };
    }

    const normalizedStatus = VALID_PROJECT_STATUSES.has(status)
      ? (status as ProjectStatus)
      : (existing.status as ProjectStatus);

    const cleanClientId = clientId && String(clientId).trim() !== '' ? String(clientId).trim() : null;
    if (cleanClientId && !(await ClientModel.existsForTenant(cleanClientId, effectiveTenantId))) {
      return {
        status: 'VALIDATION_ERROR' as const,
        error: 'Selected client does not belong to this organization.',
      };
    }

    const parsedBudget = parseOptionalNonNegativeNumber(budget);
    if (!parsedBudget.valid) {
      return { status: 'VALIDATION_ERROR' as const, error: 'Budget must be a valid non-negative number.' };
    }

    const parsedStart = parseOptionalDateInput(startDate);
    const parsedEnd = parseOptionalDateInput(endDate);
    if (!parsedStart.valid || !parsedEnd.valid) {
      return { status: 'VALIDATION_ERROR' as const, error: 'Please enter valid start and end dates.' };
    }

    if (parsedStart.value && parsedEnd.value && parsedEnd.value < parsedStart.value) {
      return {
        status: 'VALIDATION_ERROR' as const,
        error: 'Target end date cannot be earlier than the start date.',
      };
    }

    const duplicate = await ProjectModel.findByTenantAndCodeExcludingId(
      effectiveTenantId,
      trimmedCode,
      params.projectId
    );
    if (duplicate) {
      return {
        status: 'VALIDATION_ERROR' as const,
        error: `Another project with code "${trimmedCode}" already exists.`,
      };
    }

    const completedAt =
      normalizedStatus === ProjectStatus.COMPLETED
        ? existing.completed_at
          ? new Date(existing.completed_at)
          : new Date()
        : null;

    const updated = await ProjectModel.update(
      params.projectId,
      access.isSuper ? null : effectiveTenantId,
      {
        clientId: cleanClientId,
        name: trimmedName,
        code: trimmedCode,
        description: typeof description === 'string' && description.trim() !== '' ? description.trim() : null,
        status: normalizedStatus,
        budget: parsedBudget.value,
        startDate: parsedStart.value,
        endDate: parsedEnd.value,
        completedAt,
      }
    );

    if (!updated) {
      return { status: 'UPDATE_FAILED' as const, error: 'Project could not be updated.' };
    }

    this.dispatchProgress({
      projectId: params.projectId,
      fromStatus: existing.status,
      toStatus: updated.status,
      actorId: params.user?.id,
    });

    return { status: 'OK' as const, existing, updated };
  }

  static async getShowData(params: { user: any; tenantId?: string; projectId: string }) {
    const access = await this.verifyProjectAccess(params);
    if (access.denied && !params.tenantId && !access.isSuper) {
      return { status: 'LOGIN_REQUIRED' as const };
    }
    if (!access.project) {
      return {
        status: 'NOT_FOUND' as const,
        error: access.denied
          ? 'You do not have permission to access this project.'
          : 'Project not found.',
      };
    }

    const project = access.project;
    const bundle = await ProjectModel.findProjectShowBundle(params.projectId, project.tenant_id);

    const teamMembers = bundle.members.map((m: any) => ({
      id: m.id,
      user_id: m.user_id,
      first_name: m.first_name,
      last_name: m.last_name,
      email: m.email,
      phone: m.phone,
      role: m.user_global_role || m.role,
      project_role: m.role_in_project || 'Contributor',
      joined_at: m.joined_at,
      source: 'member',
    }));

    const existingUserIds = new Set(teamMembers.map((m: any) => m.user_id));
    bundle.tasks.forEach((t: any) => {
      if (t.assigned_to_id && !existingUserIds.has(t.assigned_to_id) && t.first_name) {
        teamMembers.push({
          id: t.id,
          user_id: t.assigned_to_id,
          first_name: t.first_name,
          last_name: t.last_name,
          email: t.email || '',
          phone: t.phone || '',
          role: 'TEAM_MEMBER',
          project_role: 'Task Assignee',
          joined_at: t.created_at,
          source: 'task',
        });
        existingUserIds.add(t.assigned_to_id);
      }
    });

    return {
      status: 'OK' as const,
      project,
      tasks: bundle.tasks,
      members: bundle.members,
      teamMembers,
      availableUsers: bundle.users,
      teamUsers: bundle.users,
      assignableUsers: [
        ...bundle.users,
        ...(await ProjectParticipantModel.findAssignableExternalMembers(params.projectId)).map((u: any) => ({
          ...u,
          is_external: true,
        })),
      ],
      documents: bundle.documents,
      invoices: bundle.invoices,
      quotations: bundle.quotations,
      expenses: bundle.expenses,
      canModifyTasks: this.canMutateTasks(params.user),
    };
  }

  static async addTask(params: { user: any; tenantId?: string; projectId: string; body: any }) {
    const access = await this.verifyProjectAccess({
      user: params.user,
      tenantId: params.tenantId,
      projectId: params.projectId,
    });
    if (access.denied && !params.tenantId && !access.isSuper) {
      return { status: 'LOGIN_REQUIRED' as const };
    }
    if (!access.project) {
      return {
        status: 'PROJECT_NOT_FOUND' as const,
        error: access.denied
          ? 'You do not have permission to add tasks to this project.'
          : 'Project not found.',
      };
    }
    if (!this.canMutateTasks(params.user)) {
      return {
        status: 'FORBIDDEN' as const,
        error: 'You do not have permission to modify tasks in this project.',
      };
    }

    const { title, description, assignedToId, priority, estimatedHours, startDate, dueDate, dependsOnTaskId, progressPct } = params.body;
    const trimmedTitle = typeof title === 'string' ? title.trim() : '';
    if (!trimmedTitle) {
      return { status: 'VALIDATION_ERROR' as const, error: 'Task title is required.' };
    }

    const effectiveTenantId: string = access.project.tenant_id;
    const cleanAssignee =
      assignedToId && String(assignedToId).trim() !== '' ? String(assignedToId).trim() : null;
    if (cleanAssignee && !(await this.isAssignableUser(cleanAssignee, params.projectId, effectiveTenantId))) {
      return {
        status: 'VALIDATION_ERROR' as const,
        error: 'Selected assignee is not on this project or in this organization.',
      };
    }

    const parsedHours = parseOptionalNonNegativeNumber(estimatedHours);
    if (!parsedHours.valid) {
      return {
        status: 'VALIDATION_ERROR' as const,
        error: 'Estimated hours must be a valid non-negative number.',
      };
    }

    const parsedStart = parseOptionalDateInput(startDate);
    if (!parsedStart.valid) {
      return { status: 'VALIDATION_ERROR' as const, error: 'Please provide a valid task start date.' };
    }

    const parsedDue = parseOptionalDateInput(dueDate);
    if (!parsedDue.valid) {
      return { status: 'VALIDATION_ERROR' as const, error: 'Please provide a valid task due date.' };
    }

    if (parsedStart.value && parsedDue.value && parsedDue.value < parsedStart.value) {
      return { status: 'VALIDATION_ERROR' as const, error: 'Task due date cannot be earlier than its start date.' };
    }

    const cleanDependsOn =
      dependsOnTaskId && String(dependsOnTaskId).trim() !== '' ? String(dependsOnTaskId).trim() : null;
    if (cleanDependsOn) {
      const pred = await TaskModel.findByIdAndProject(cleanDependsOn, params.projectId, effectiveTenantId);
      if (!pred) {
        return {
          status: 'VALIDATION_ERROR' as const,
          error: 'Selected predecessor task does not belong to this project.',
        };
      }
    }

    const parsedProgress =
      progressPct !== undefined && progressPct !== null && String(progressPct).trim() !== ''
        ? Math.max(0, Math.min(100, Math.round(Number(progressPct) || 0)))
        : 0;

    const normalizedPriority = VALID_TASK_PRIORITIES.has(priority)
      ? (priority as TaskPriority)
      : TaskPriority.MEDIUM;

    const createdTask = await TaskModel.create({
      tenantId: effectiveTenantId,
      projectId: params.projectId,
      title: trimmedTitle,
      description: typeof description === 'string' && description.trim() !== '' ? description.trim() : null,
      assignedToId: cleanAssignee,
      priority: normalizedPriority,
      status: TaskStatus.TODO,
      estimatedHours: parsedHours.value,
      startDate: parsedStart.value,
      dueDate: parsedDue.value,
      progressPct: parsedProgress,
      dependsOnTaskId: cleanDependsOn,
    });

    if (createdTask.assignedToId) {
      JobQueue.dispatch('notify.taskAssigned', {
        taskId: createdTask.id,
        assignedById: params.user?.id || null,
      });
    }

    return { status: 'OK' as const, project: access.project, task: createdTask };
  }

  static async updateTask(params: {
    user: any;
    tenantId?: string;
    projectId: string;
    taskId: string;
    body: any;
  }) {
    const access = await this.verifyProjectAccess({
      user: params.user,
      tenantId: params.tenantId,
      projectId: params.projectId,
    });
    if (access.denied && !params.tenantId && !access.isSuper) {
      return { status: 'LOGIN_REQUIRED' as const };
    }
    if (!access.project) {
      return {
        status: 'PROJECT_NOT_FOUND' as const,
        error: access.denied
          ? 'You do not have permission to edit tasks in this project.'
          : 'Project not found.',
      };
    }
    if (!this.canMutateTasks(params.user)) {
      return {
        status: 'FORBIDDEN' as const,
        error: 'You do not have permission to edit tasks in this project.',
      };
    }

    const effectiveTenantId: string = access.project.tenant_id;
    const existingTask = await TaskModel.findByIdAndProject(
      params.taskId,
      params.projectId,
      access.isSuper ? null : effectiveTenantId
    );
    if (!existingTask) {
      return { status: 'TASK_NOT_FOUND' as const, error: 'Task not found.' };
    }

    const {
      title,
      description,
      assignedToId,
      priority,
      status,
      startDate,
      dueDate,
      estimatedHours,
      actualHours,
      progressPct,
      dependsOnTaskId,
    } = params.body;
    const trimmedTitle = typeof title === 'string' ? title.trim() : '';
    if (!trimmedTitle) {
      return { status: 'VALIDATION_ERROR' as const, error: 'Task title is required.' };
    }

    const normalizedStatus = VALID_TASK_STATUSES.has(status)
      ? (status as TaskStatus)
      : existingTask.status;
    const normalizedPriority = VALID_TASK_PRIORITIES.has(priority)
      ? (priority as TaskPriority)
      : existingTask.priority;

    const cleanAssignee =
      assignedToId && String(assignedToId).trim() !== '' ? String(assignedToId).trim() : null;
    if (cleanAssignee && !(await this.isAssignableUser(cleanAssignee, params.projectId, effectiveTenantId))) {
      return {
        status: 'VALIDATION_ERROR' as const,
        error: 'Selected assignee is not on this project or in this organization.',
      };
    }

    const parsedEstHours = parseOptionalNonNegativeNumber(estimatedHours);
    const parsedActHours = parseOptionalNonNegativeNumber(actualHours);
    if (!parsedEstHours.valid || !parsedActHours.valid) {
      return {
        status: 'VALIDATION_ERROR' as const,
        error: 'Estimated and actual hours must be valid non-negative numbers.',
      };
    }

    const parsedStart = parseOptionalDateInput(startDate);
    if (!parsedStart.valid) {
      return { status: 'VALIDATION_ERROR' as const, error: 'Please enter a valid start date.' };
    }

    const parsedDue = parseOptionalDateInput(dueDate);
    if (!parsedDue.valid) {
      return { status: 'VALIDATION_ERROR' as const, error: 'Please enter a valid due date.' };
    }

    if (parsedStart.value && parsedDue.value && parsedDue.value < parsedStart.value) {
      return { status: 'VALIDATION_ERROR' as const, error: 'Task due date cannot be earlier than its start date.' };
    }

    const cleanDependsOn =
      dependsOnTaskId && String(dependsOnTaskId).trim() !== '' ? String(dependsOnTaskId).trim() : null;
    if (cleanDependsOn) {
      if (cleanDependsOn === params.taskId) {
        return { status: 'VALIDATION_ERROR' as const, error: 'A task cannot depend on itself.' };
      }
      const projectTasks = await TaskModel.findByProject(params.projectId);
      const taskMap = new Map(projectTasks.map((t) => [t.id, t]));
      if (!taskMap.has(cleanDependsOn)) {
        return {
          status: 'VALIDATION_ERROR' as const,
          error: 'Selected predecessor task does not belong to this project.',
        };
      }
      // Walk predecessor chain to guard against circular dependency loops
      let cursor: string | null | undefined = cleanDependsOn;
      const visited = new Set<string>([params.taskId]);
      while (cursor) {
        if (visited.has(cursor)) {
          return {
            status: 'VALIDATION_ERROR' as const,
            error: 'Circular task dependency detected. Choose a different predecessor.',
          };
        }
        visited.add(cursor);
        cursor = taskMap.get(cursor)?.dependsOnTaskId || null;
      }
    }

    let nextProgress = existingTask.progressPct ?? 0;
    if (progressPct !== undefined && progressPct !== null && String(progressPct).trim() !== '') {
      nextProgress = Math.max(0, Math.min(100, Math.round(Number(progressPct) || 0)));
    }
    if (normalizedStatus === TaskStatus.COMPLETED) {
      nextProgress = 100;
    } else if (existingTask.status === TaskStatus.COMPLETED && nextProgress === 100) {
      nextProgress = normalizedStatus === TaskStatus.TODO ? 0 : 50;
    }

    const completedAt =
      normalizedStatus === TaskStatus.COMPLETED ? existingTask.completedAt || new Date() : null;

    const updatedTask = await TaskModel.update(
      params.taskId,
      params.projectId,
      access.isSuper ? null : effectiveTenantId,
      {
        assignedToId: cleanAssignee,
        title: trimmedTitle,
        description: typeof description === 'string' && description.trim() !== '' ? description.trim() : null,
        status: normalizedStatus,
        priority: normalizedPriority,
        estimatedHours: parsedEstHours.value,
        actualHours: parsedActHours.value,
        startDate: parsedStart.value,
        dueDate: parsedDue.value,
        progressPct: nextProgress,
        dependsOnTaskId: cleanDependsOn,
        completedAt,
      }
    );

    if (!updatedTask) {
      return { status: 'UPDATE_FAILED' as const, error: 'Failed to update task.' };
    }

    this.dispatchProgress({
      projectId: params.projectId,
      taskId: updatedTask.id,
      fromStatus: existingTask.status,
      toStatus: updatedTask.status,
      actorId: params.user?.id,
    });

    if (updatedTask.assignedToId && updatedTask.assignedToId !== existingTask.assignedToId) {
      JobQueue.dispatch('notify.taskAssigned', {
        taskId: updatedTask.id,
        assignedById: params.user?.id || null,
      });
    }

    return {
      status: 'OK' as const,
      project: access.project,
      existingTask,
      updatedTask,
    };
  }

  static async updateTaskStatus(params: {
    user: any;
    tenantId?: string;
    projectId: string;
    taskId: string;
    nextStatusRaw: unknown;
  }) {
    const access = await this.verifyProjectAccess({
      user: params.user,
      tenantId: params.tenantId,
      projectId: params.projectId,
    });
    if (access.denied && !params.tenantId && !access.isSuper) {
      return { status: 'LOGIN_REQUIRED' as const, httpStatus: 401, jsonError: 'Authentication required' };
    }
    if (!access.project) {
      return {
        status: 'PROJECT_NOT_FOUND' as const,
        httpStatus: access.denied ? 403 : 404,
        jsonError: access.denied ? 'Access denied' : 'Project not found',
        flashError: access.denied
          ? 'You do not have permission to update tasks in this project.'
          : 'Project not found.',
      };
    }
    if (!this.canMutateTasks(params.user)) {
      return {
        status: 'FORBIDDEN' as const,
        httpStatus: 403,
        jsonError: 'Permission denied',
        flashError: 'You do not have permission to update task status.',
      };
    }

    const nextStatus = String(params.nextStatusRaw || '').trim();
    if (!VALID_TASK_STATUSES.has(nextStatus)) {
      return {
        status: 'INVALID_STATUS' as const,
        httpStatus: 400,
        jsonError: 'Invalid task status',
        flashError: 'Invalid task status.',
      };
    }

    const effectiveTenantId: string = access.project.tenant_id;
    const existingTask = await TaskModel.findByIdAndProject(
      params.taskId,
      params.projectId,
      access.isSuper ? null : effectiveTenantId
    );
    if (!existingTask) {
      return {
        status: 'TASK_NOT_FOUND' as const,
        httpStatus: 404,
        jsonError: 'Task not found',
        flashError: 'Task not found.',
      };
    }

    const updatedTask = await TaskModel.updateStatus(
      params.taskId,
      params.projectId,
      access.isSuper ? null : effectiveTenantId,
      nextStatus as TaskStatus
    );
    if (!updatedTask) {
      return {
        status: 'UPDATE_FAILED' as const,
        httpStatus: 500,
        jsonError: 'Failed to update task status',
        flashError: 'Failed to update task status.',
      };
    }

    this.dispatchProgress({
      projectId: params.projectId,
      taskId: updatedTask.id,
      fromStatus: existingTask.status,
      toStatus: updatedTask.status,
      actorId: params.user?.id,
    });

    return {
      status: 'OK' as const,
      project: access.project,
      existingTask,
      updatedTask,
      statusLabel: TASK_STATUS_LABELS[updatedTask.status] || updatedTask.status,
    };
  }

  static async updateTaskSchedule(params: {
    user: any;
    tenantId?: string;
    projectId: string;
    taskId: string;
    body: any;
  }) {
    const access = await this.verifyProjectAccess({
      user: params.user,
      tenantId: params.tenantId,
      projectId: params.projectId,
    });
    if (access.denied && !params.tenantId && !access.isSuper) {
      return { status: 'LOGIN_REQUIRED' as const, httpStatus: 401, jsonError: 'Authentication required' };
    }
    if (!access.project) {
      return {
        status: 'PROJECT_NOT_FOUND' as const,
        httpStatus: access.denied ? 403 : 404,
        jsonError: access.denied ? 'Access denied' : 'Project not found',
      };
    }
    if (!this.canMutateTasks(params.user)) {
      return {
        status: 'FORBIDDEN' as const,
        httpStatus: 403,
        jsonError: 'You do not have permission to reschedule tasks in this project.',
      };
    }

    const effectiveTenantId: string = access.project.tenant_id;
    const existingTask = await TaskModel.findByIdAndProject(
      params.taskId,
      params.projectId,
      access.isSuper ? null : effectiveTenantId
    );
    if (!existingTask) {
      return { status: 'TASK_NOT_FOUND' as const, httpStatus: 404, jsonError: 'Task not found' };
    }

    const body = params.body || {};
    const hasStartDate = Object.prototype.hasOwnProperty.call(body, 'startDate');
    const hasDueDate = Object.prototype.hasOwnProperty.call(body, 'dueDate');
    const hasProgressPct = Object.prototype.hasOwnProperty.call(body, 'progressPct');
    const hasDependsOn = Object.prototype.hasOwnProperty.call(body, 'dependsOnTaskId');

    const parsedStart = hasStartDate ? parseOptionalDateInput(body.startDate) : { valid: true, value: existingTask.startDate || null };
    const parsedDue = hasDueDate ? parseOptionalDateInput(body.dueDate) : { valid: true, value: existingTask.dueDate || null };
    if (!parsedStart.valid || !parsedDue.valid) {
      return { status: 'VALIDATION_ERROR' as const, httpStatus: 400, jsonError: 'Please provide valid start and due dates.' };
    }
    if (parsedStart.value && parsedDue.value && parsedDue.value < parsedStart.value) {
      return { status: 'VALIDATION_ERROR' as const, httpStatus: 400, jsonError: 'Due date cannot be earlier than start date.' };
    }

    let cleanDependsOn: string | null | undefined = undefined;
    if (hasDependsOn) {
      cleanDependsOn =
        body.dependsOnTaskId && String(body.dependsOnTaskId).trim() !== ''
          ? String(body.dependsOnTaskId).trim()
          : null;
      if (cleanDependsOn) {
        if (cleanDependsOn === params.taskId) {
          return { status: 'VALIDATION_ERROR' as const, httpStatus: 400, jsonError: 'A task cannot depend on itself.' };
        }
        const projectTasks = await TaskModel.findByProject(params.projectId);
        const taskMap = new Map(projectTasks.map((t) => [t.id, t]));
        if (!taskMap.has(cleanDependsOn)) {
          return { status: 'VALIDATION_ERROR' as const, httpStatus: 400, jsonError: 'Predecessor task not found in this project.' };
        }
        let cursor: string | null | undefined = cleanDependsOn;
        const visited = new Set<string>([params.taskId]);
        while (cursor) {
          if (visited.has(cursor)) {
            return { status: 'VALIDATION_ERROR' as const, httpStatus: 400, jsonError: 'Circular dependency detected.' };
          }
          visited.add(cursor);
          cursor = taskMap.get(cursor)?.dependsOnTaskId || null;
        }
      }
    }

    let parsedProgress: number | undefined = undefined;
    if (hasProgressPct) {
      const n = Number(body.progressPct);
      if (isNaN(n) || n < 0 || n > 100) {
        return { status: 'VALIDATION_ERROR' as const, httpStatus: 400, jsonError: 'Progress must be between 0 and 100.' };
      }
      parsedProgress = Math.round(n);
    }

    const updatedTask = await TaskModel.updateSchedule(
      params.taskId,
      params.projectId,
      access.isSuper ? null : effectiveTenantId,
      {
        hasStartDate,
        startDate: parsedStart.value,
        hasDueDate,
        dueDate: parsedDue.value,
        hasProgressPct,
        progressPct: parsedProgress,
        hasDependsOn,
        dependsOnTaskId: cleanDependsOn,
      }
    );

    if (!updatedTask) {
      return { status: 'UPDATE_FAILED' as const, httpStatus: 500, jsonError: 'Failed to update task schedule.' };
    }

    return {
      status: 'OK' as const,
      project: access.project,
      existingTask,
      updatedTask,
    };
  }

  static async uploadDocument(params: {
    user: any;
    tenantId?: string;
    projectId: string;
    file?: Express.Multer.File;
    documentNameRaw?: string;
  }) {
    const access = await this.verifyProjectAccess({
      user: params.user,
      tenantId: params.tenantId,
      projectId: params.projectId,
    });
    if (access.denied && !params.tenantId && !access.isSuper) {
      return { status: 'LOGIN_REQUIRED' as const };
    }
    if (!access.project) {
      return {
        status: 'PROJECT_NOT_FOUND' as const,
        error: access.denied
          ? 'You do not have permission to upload files to this project.'
          : 'Project not found.',
      };
    }
    if (!this.canMutateTasks(params.user)) {
      return {
        status: 'FORBIDDEN' as const,
        error: 'You do not have permission to upload files to this project.',
      };
    }
    if (!params.file) {
      return { status: 'VALIDATION_ERROR' as const, error: 'Please select a file to upload.' };
    }

    const effectiveTenantId: string = access.project.tenant_id;
    const uploadResult = await storageService.uploadTenantFile(
      effectiveTenantId,
      params.file,
      `projects/${params.projectId}`
    );
    const documentName = params.documentNameRaw?.trim() || params.file.originalname;

    await ProjectModel.createDocument({
      tenantId: effectiveTenantId,
      projectId: params.projectId,
      name: documentName,
      fileUrl: uploadResult.storagePath,
      fileSize: params.file.size,
      fileType: params.file.mimetype,
      uploadedById: params.user?.id || null,
    });

    return {
      status: 'OK' as const,
      documentName,
      fileSize: params.file.size,
      storageType: uploadResult.storageType,
      url: uploadResult.url,
    };
  }

  static async fetchAuthorizedDocument(params: {
    user: any;
    tenantId?: string;
    projectId: string;
    docId: string;
  }): Promise<{
    statusCode: number;
    error?: string;
    project?: any;
    doc?: any;
    buffer?: Buffer;
  }> {
    const access = await this.verifyProjectAccess({
      user: params.user,
      tenantId: params.tenantId,
      projectId: params.projectId,
    });
    if (access.denied && !params.tenantId && !access.isSuper) {
      return { statusCode: 401, error: 'Authentication required.' };
    }
    if (!access.project) {
      return {
        statusCode: access.denied ? 403 : 404,
        error: access.denied
          ? 'You do not have permission to access this project.'
          : 'Project not found.',
      };
    }

    const doc = await ProjectModel.findDocumentById(
      params.docId,
      params.projectId,
      access.project.tenant_id
    );
    if (!doc) {
      return { statusCode: 404, error: 'Document not found.' };
    }

    const fileData = await storageService.getFileBuffer(doc.file_url);
    if (!fileData) {
      return { statusCode: 404, error: 'File contents could not be retrieved from storage.' };
    }

    return {
      statusCode: 200,
      project: access.project,
      doc,
      buffer: fileData.buffer,
    };
  }

  static resolveEffectiveFilename(doc: any, extension: string): string {
    const rawName = String(doc?.name || 'document');
    const hasExt = Boolean(path.posix.extname(rawName.replace(/\\/g, '/')));
    return !hasExt && extension ? `${rawName}${extension}` : rawName;
  }

  static async buildDocumentPreviewResponse(params: {
    user: any;
    tenantId?: string;
    projectId: string;
    docId: string;
  }) {
    const result = await this.fetchAuthorizedDocument(params);
    if (!result.doc || !result.buffer) {
      return {
        ok: false as const,
        statusCode: result.statusCode,
        error: result.error || 'Unable to load file.',
      };
    }

    const { doc, buffer } = result;
    const classification = classifyFile(doc.name, doc.file_type, doc.file_url);
    const effectiveName = this.resolveEffectiveFilename(doc, classification.extension);
    const signatureValid = matchesExpectedSignature(buffer, classification);

    if (signatureValid && classification.kind === 'pdf') {
      return {
        ok: true as const,
        headers: {
          'Content-Type': 'application/pdf',
          'Content-Disposition': buildContentDisposition('inline', effectiveName),
          'Content-Security-Policy': "default-src 'self'; object-src 'self'; frame-ancestors 'self'",
        },
        buffer,
      };
    }

    if (signatureValid && classification.kind === 'image') {
      return {
        ok: true as const,
        headers: {
          'Content-Type': classification.safeContentType,
          'Content-Disposition': buildContentDisposition('inline', effectiveName),
          'Content-Security-Policy': classification.isSvg
            ? "default-src 'none'; style-src 'unsafe-inline'; sandbox"
            : "default-src 'none'",
        },
        buffer,
      };
    }

    if (
      classification.kind === 'text' ||
      (classification.kind === 'spreadsheet' && classification.extension === '.csv')
    ) {
      return {
        ok: true as const,
        headers: {
          'Content-Type': 'text/plain; charset=utf-8',
          'Content-Disposition': buildContentDisposition('inline', effectiveName),
          'Content-Security-Policy': "default-src 'none'",
        },
        buffer,
      };
    }

    return {
      ok: true as const,
      headers: {
        'Content-Type': 'application/octet-stream',
        'Content-Disposition': buildContentDisposition('attachment', effectiveName),
      },
      buffer,
    };
  }

  static async buildDocumentPreviewData(params: {
    user: any;
    tenantId?: string;
    projectId: string;
    docId: string;
  }) {
    const result = await this.fetchAuthorizedDocument(params);
    if (!result.doc || !result.buffer) {
      return {
        ok: false as const,
        statusCode: result.statusCode,
        error: result.error || 'Document unavailable.',
      };
    }

    const { doc, buffer } = result;
    const classification = classifyFile(doc.name, doc.file_type, doc.file_url);
    const effectiveName = this.resolveEffectiveFilename(doc, classification.extension);
    const signatureValid = matchesExpectedSignature(buffer, classification);

    const basePayload = {
      fileName: effectiveName,
      displayName: doc.name,
      mimeType: doc.file_type || classification.safeContentType,
      fileSize: doc.file_size || buffer.length,
      previewUrl: `/projects/${params.projectId}/documents/${params.docId}/preview`,
      downloadUrl: `/projects/${params.projectId}/documents/${params.docId}/download`,
    };

    if ((classification.kind === 'pdf' || classification.kind === 'image') && !signatureValid) {
      return {
        ok: true as const,
        payload: {
          ...basePayload,
          kind: 'unsupported',
          message:
            'This file header does not match its declared format and cannot be previewed inline. Please download it safely to inspect.',
        },
      };
    }

    if (classification.kind === 'pdf') {
      return { ok: true as const, payload: { ...basePayload, kind: 'pdf' } };
    }

    if (classification.kind === 'image') {
      return {
        ok: true as const,
        payload: { ...basePayload, kind: 'image', isSvg: classification.isSvg },
      };
    }

    if (classification.kind === 'text') {
      const textPreview = extractTextPreview(buffer);
      return {
        ok: true as const,
        payload: {
          ...basePayload,
          kind: 'text',
          text: textPreview.text,
          truncated: textPreview.truncated,
        },
      };
    }

    if (classification.kind === 'spreadsheet') {
      try {
        const sheets = extractSpreadsheetPreview(buffer, classification.extension === '.csv');
        return { ok: true as const, payload: { ...basePayload, kind: 'spreadsheet', sheets } };
      } catch {
        return {
          ok: true as const,
          payload: {
            ...basePayload,
            kind: 'unsupported',
            message:
              'Unable to parse spreadsheet for inline preview. You can download the file to view it.',
          },
        };
      }
    }

    if (classification.kind === 'docx') {
      try {
        const paragraphs = extractDocxParagraphs(buffer);
        return { ok: true as const, payload: { ...basePayload, kind: 'docx', paragraphs } };
      } catch {
        return {
          ok: true as const,
          payload: {
            ...basePayload,
            kind: 'unsupported',
            message:
              'Unable to extract text preview from this Word document. Please download it to open locally.',
          },
        };
      }
    }

    if (classification.kind === 'zip') {
      const entries = extractZipEntries(buffer);
      return { ok: true as const, payload: { ...basePayload, kind: 'zip', entries } };
    }

    return {
      ok: true as const,
      payload: {
        ...basePayload,
        kind: 'unsupported',
        message:
          'In-app preview is not available for this file format. Use the Download button to open it on your device.',
      },
    };
  }

  static async buildDocumentDownload(params: {
    user: any;
    tenantId?: string;
    projectId: string;
    docId: string;
  }) {
    const result = await this.fetchAuthorizedDocument(params);
    if (!result.doc || !result.buffer) {
      return {
        ok: false as const,
        error: result.error || 'Document could not be downloaded.',
      };
    }

    const classification = classifyFile(result.doc.name, result.doc.file_type, result.doc.file_url);
    const effectiveName = this.resolveEffectiveFilename(result.doc, classification.extension);
    return {
      ok: true as const,
      contentDisposition: buildContentDisposition('attachment', effectiveName),
      buffer: result.buffer,
    };
  }

  static async deleteDocument(params: {
    user: any;
    tenantId?: string;
    projectId: string;
    docId: string;
  }) {
    const access = await this.verifyProjectAccess({
      user: params.user,
      tenantId: params.tenantId,
      projectId: params.projectId,
    });
    if (access.denied && !params.tenantId && !access.isSuper) {
      return { status: 'LOGIN_REQUIRED' as const };
    }
    if (!access.project) {
      return {
        status: 'PROJECT_NOT_FOUND' as const,
        error: access.denied
          ? 'You do not have permission to delete files from this project.'
          : 'Project not found.',
      };
    }

    const doc = await ProjectModel.findDocumentById(
      params.docId,
      params.projectId,
      access.project.tenant_id
    );
    if (!doc) {
      return { status: 'DOC_NOT_FOUND' as const, error: 'Document not found.' };
    }

    await storageService.deleteFile(doc.file_url);
    await ProjectModel.deleteDocumentById(params.docId);

    return { status: 'OK' as const, doc };
  }

  static async addMember(params: { tenantId?: string; projectId: string; body: any }) {
    const { userId, roleInProject, role, projectRole, rateType, rate } = params.body;
    const assignedRole = String(roleInProject || role || projectRole || 'Contributor').trim();

    if (!params.tenantId || !userId) {
      return { status: 'VALIDATION_ERROR' as const, error: 'Please select a team member to assign.' };
    }

    const project = await ProjectModel.findRawByIdAndTenant(params.projectId, params.tenantId);
    if (!project) {
      return { status: 'PROJECT_NOT_FOUND' as const, error: 'Project not found.' };
    }

    const user = await UserModel.findBasicForTenant(userId, params.tenantId);
    if (!user) {
      return {
        status: 'VALIDATION_ERROR' as const,
        error: 'Selected user was not found in your organization.',
      };
    }

    await ProjectModel.upsertMember({
      projectId: params.projectId,
      userId,
      roleInProject: assignedRole,
      rateType: rateType || 'hourly',
      rate: rate ? parseFloat(rate) : null,
    });

    return {
      status: 'OK' as const,
      project,
      user,
      roleInProject,
    };
  }

  static async removeMember(params: { tenantId?: string; projectId: string; memberId: string }) {
    const project = await ProjectModel.findRawByIdAndTenant(
      params.projectId,
      params.tenantId || null
    );
    if (!project) {
      return { status: 'PROJECT_NOT_FOUND' as const, error: 'Project not found.' };
    }

    await ProjectModel.removeMember(params.projectId, params.memberId);
    return { status: 'OK' as const, project };
  }

  static async findTaskForDeletion(params: {
    user: any;
    tenantId?: string;
    projectId: string;
    taskId: string;
  }) {
    const isSuper = params.user?.role === 'SUPER_ADMIN';
    const effectiveTenantId = params.tenantId && !isSuper ? params.tenantId : null;

    const project = await ProjectModel.findRawByIdAndTenant(params.projectId, effectiveTenantId);
    if (!project) {
      return { status: 'PROJECT_NOT_FOUND' as const, error: 'Project not found.' };
    }

    const task = await TaskModel.findRawByIdAndProject(
      params.taskId,
      params.projectId,
      effectiveTenantId
    );
    if (!task) {
      return { status: 'TASK_NOT_FOUND' as const, error: 'Task not found.' };
    }

    return { status: 'OK' as const, project, task };
  }

  static async deleteVerifiedTask(taskId: string): Promise<void> {
    await TaskModel.deleteById(taskId);
  }

  static async prepareProjectDeletion(params: { user: any; tenantId?: string; projectId: string }) {
    const isSuper = params.user?.role === 'SUPER_ADMIN';
    const effectiveTenantId = params.tenantId && !isSuper ? params.tenantId : null;

    const project = await ProjectModel.findRawByIdAndTenant(params.projectId, effectiveTenantId);
    if (!project) {
      return { status: 'PROJECT_NOT_FOUND' as const, error: 'Project not found.' };
    }

    const summary = await ProjectModel.getDeletionSummary(params.projectId);
    return { status: 'OK' as const, project, summary };
  }

  static async executeProjectDeletion(projectId: string, documentUrls: string[]): Promise<void> {
    for (const fileUrl of documentUrls) {
      try {
        if (fileUrl) await storageService.deleteFile(fileUrl);
      } catch {
        // Ignore storage deletion failure during project cascade cleanup
      }
    }
    await ProjectModel.deleteProjectCascade(projectId);
  }
}

export default ProjectService;
