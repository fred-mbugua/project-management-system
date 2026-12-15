// ══════════════════════════════════════════════════════════════════════
// Project Controller - Thin HTTP Layer
// Delegates all business logic to ProjectService
// ══════════════════════════════════════════════════════════════════════

import { Request, Response, NextFunction } from 'express';
import { AuditAction } from '../models';
import { ProjectService } from '../services/project.service';
import { ProjectCollaborationService } from '../services/projectCollaboration.service';
import { extractPaginationParams, calculatePagination } from '../utils/pagination';
import ActionLogService from '../services/actionLog.service';
import { AssetService } from '../services/asset.service';
import { formatKES } from '../utils/taxCalculator';
import logger from '../utils/logger';
import {
  exportGantt,
  GANTT_EXPORT_FORMATS,
  GanttExportFormat,
  GanttExportUnavailableError,
} from '../services/ganttExport.service';
import { buildContentDisposition } from '../utils/filePreview';

const projectLogger = logger.child('ProjectController');

export class ProjectController {
  /**
   * List all projects for current tenant with pagination, search, and date filters
   */
  index = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const params = extractPaginationParams(req, 10);
      const outcome = await ProjectService.listProjects({
        user: req.user,
        tenantId: req.tenantId,
        search: params.search,
        startDate: params.startDate,
        endDate: params.endDate,
        status: params.status,
        limit: params.limit,
        offset: params.offset,
      });

      if (outcome.status === 'LOGIN_REQUIRED') {
        res.redirect('/auth/login');
        return;
      }

      const pagination = calculatePagination(outcome.total, params, req);
      res.render('pages/projects/index', {
        title: 'Projects',
        projects: outcome.projects,
        pagination,
        filters: params,
        formatKES,
      });
    } catch (error) {
      projectLogger.error('Failed to list projects', { error: String(error) });
      next(error);
    }
  };

  /**
   * Render create project form
   */
  showNew = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const outcome = await ProjectService.getNewFormData(req.tenantId);
      if (outcome.status === 'LIMIT_REACHED') {
        req.flash('error', outcome.error);
        res.redirect('/projects');
        return;
      }

      res.render('pages/projects/new', {
        title: 'New project',
        clients: outcome.clients,
      });
    } catch (error) {
      next(error);
    }
  };

  /**
   * Create new project
   */
  create = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const outcome = await ProjectService.createProject({
        tenantId: req.tenantId,
        body: req.body || {},
      });

      if (outcome.status === 'LOGIN_REQUIRED') {
        res.redirect('/auth/login');
        return;
      }
      if (outcome.status === 'LIMIT_REACHED') {
        req.flash('error', outcome.error);
        res.redirect('/projects');
        return;
      }
      if (outcome.status === 'VALIDATION_ERROR') {
        req.flash('error', outcome.error);
        res.redirect('/projects/new');
        return;
      }

      const { project } = outcome;
      await ActionLogService.record(req, {
        action: AuditAction.CREATE,
        entityType: 'PROJECT',
        entityId: project.id,
        description: `Created new project "${project.name}" (${project.code})`,
        metadata: { name: project.name, code: project.code, budget: project.budget },
      });

      const invites = await ProjectCollaborationService.inviteOnProjectCreate({
        user: req.user,
        project,
        body: req.body || {},
      });

      req.flash(
        'success',
        `Project "${project.name}" (${project.code}) created successfully.` +
          (invites.invited ? ` ${invites.invited} invitation${invites.invited === 1 ? '' : 's'} sent.` : '')
      );
      if (invites.skipped.length) {
        req.flash('warning', 'Not invited: ' + invites.skipped.map((s) => `${s.email} (${s.reason})`).join('; '));
      }
      res.redirect(`/projects/${project.id}${invites.invited ? '#access' : ''}`);
    } catch (error) {
      projectLogger.error('Failed to create project', { error: String(error) });
      next(error);
    }
  };

  /**
   * Render edit project form
   */
  showEdit = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const projectId = String(req.params.id);
      const outcome = await ProjectService.getEditFormData({
        user: req.user,
        tenantId: req.tenantId,
        projectId,
      });

      if (outcome.status === 'LOGIN_REQUIRED') {
        res.redirect('/auth/login');
        return;
      }
      if (outcome.status === 'NOT_FOUND') {
        req.flash('error', outcome.error);
        res.redirect('/projects');
        return;
      }

      res.render('pages/projects/edit', {
        title: `Edit ${outcome.project.name}`,
        project: outcome.project,
        clients: outcome.clients,
      });
    } catch (error) {
      projectLogger.error('Failed to load edit project form', { error: String(error) });
      next(error);
    }
  };

  /**
   * Update an existing project
   */
  update = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const projectId = String(req.params.id);
      const outcome = await ProjectService.updateProject({
        user: req.user,
        tenantId: req.tenantId,
        projectId,
        body: req.body || {},
      });

      if (outcome.status === 'LOGIN_REQUIRED') {
        res.redirect('/auth/login');
        return;
      }
      if (outcome.status === 'NOT_FOUND') {
        req.flash('error', outcome.error);
        res.redirect('/projects');
        return;
      }
      if (outcome.status === 'VALIDATION_ERROR') {
        req.flash('error', outcome.error);
        res.redirect(`/projects/${projectId}/edit`);
        return;
      }
      if (outcome.status === 'UPDATE_FAILED') {
        req.flash('error', outcome.error);
        res.redirect(`/projects/${projectId}`);
        return;
      }

      const { existing, updated } = outcome;
      await ActionLogService.record(req, {
        action: AuditAction.UPDATE,
        entityType: 'PROJECT',
        entityId: projectId,
        description: `Updated project "${updated.name}" (${updated.code})`,
        metadata: {
          before: {
            name: existing.name,
            code: existing.code,
            status: existing.status,
            budget: existing.budget,
            clientId: existing.client_id,
          },
          after: {
            name: updated.name,
            code: updated.code,
            status: updated.status,
            budget: updated.budget,
            clientId: updated.clientId,
          },
        },
      });

      req.flash('success', `Project "${updated.name}" updated successfully.`);
      res.redirect(`/projects/${projectId}`);
    } catch (error) {
      projectLogger.error('Failed to update project', { error: String(error) });
      next(error);
    }
  };

  /**
   * Show project detail with tasks and members
   */
  show = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const projectId = String(req.params.id);
      const workspaceAccess = await ProjectCollaborationService.resolveWorkspaceAccess(req.user, projectId);
      // Clients (and invited people from other organizations) use the project workspace.
      if (workspaceAccess.kind === 'CLIENT' || workspaceAccess.kind === 'MEMBER') {
        res.redirect(`/workspace/projects/${projectId}`);
        return;
      }

      const outcome = await ProjectService.getShowData({
        user: req.user,
        tenantId: req.tenantId,
        projectId,
      });

      if (outcome.status === 'LOGIN_REQUIRED') {
        res.redirect('/auth/login');
        return;
      }
      if (outcome.status === 'NOT_FOUND') {
        req.flash('error', outcome.error);
        res.redirect('/projects');
        return;
      }

      const collaboration = await ProjectCollaborationService.getManagementPanels({
        user: req.user,
        project: outcome.project,
      });

      const projectTenantId = (outcome.project as any).tenantId || (outcome.project as any).tenant_id;
      const assets = projectTenantId
        ? await AssetService.forProject(projectId, projectTenantId).catch(() => ({ projectAssets: [] }))
        : { projectAssets: [] };

      res.render('pages/projects/show', {
        projectAssets: assets.projectAssets,
        assetStatusLabels: (assets as any).assetStatusLabels || {},
        title: outcome.project.name,
        project: outcome.project,
        tasks: outcome.tasks,
        members: outcome.members,
        teamMembers: outcome.teamMembers,
        availableUsers: outcome.availableUsers,
        teamUsers: outcome.teamUsers,
        documents: outcome.documents,
        invoices: outcome.invoices,
        quotations: outcome.quotations,
        expenses: outcome.expenses,
        canModifyTasks: outcome.canModifyTasks,
        assignableUsers: outcome.assignableUsers,
        collaboration,
        formatKES,
      });
    } catch (error) {
      projectLogger.error('Failed to show project', { error: String(error) });
      next(error);
    }
  };

  /**
   * Add a task to project
   */
  addTask = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const projectId = String(req.params.id);
      const outcome = await ProjectService.addTask({
        user: req.user,
        tenantId: req.tenantId,
        projectId,
        body: req.body || {},
      });

      if (outcome.status === 'LOGIN_REQUIRED') {
        res.redirect('/auth/login');
        return;
      }
      if (outcome.status === 'PROJECT_NOT_FOUND') {
        req.flash('error', outcome.error);
        res.redirect('/projects');
        return;
      }
      if (outcome.status === 'FORBIDDEN' || outcome.status === 'VALIDATION_ERROR') {
        req.flash('error', outcome.error);
        res.redirect(`/projects/${projectId}`);
        return;
      }

      const { project, task } = outcome;
      await ActionLogService.record(req, {
        action: AuditAction.CREATE,
        entityType: 'TASK',
        entityId: task.id,
        description: `Created task "${task.title}" in project "${project.name}"`,
        metadata: {
          projectId,
          taskId: task.id,
          priority: task.priority,
          assignedToId: task.assignedToId,
        },
      });

      req.flash('success', 'Task added successfully.');
      res.redirect(`/projects/${projectId}`);
    } catch (error) {
      projectLogger.error('Failed to add task', { error: String(error) });
      next(error);
    }
  };

  /**
   * Edit an existing task in a project
   */
  updateTask = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const projectId = String(req.params.id);
      const taskId = String(req.params.taskId);
      const outcome = await ProjectService.updateTask({
        user: req.user,
        tenantId: req.tenantId,
        projectId,
        taskId,
        body: req.body || {},
      });

      if (outcome.status === 'LOGIN_REQUIRED') {
        res.redirect('/auth/login');
        return;
      }
      if (outcome.status === 'PROJECT_NOT_FOUND') {
        req.flash('error', outcome.error);
        res.redirect('/projects');
        return;
      }
      if (outcome.status !== 'OK') {
        req.flash('error', outcome.error);
        res.redirect(`/projects/${projectId}`);
        return;
      }

      const { project, existingTask, updatedTask } = outcome;
      await ActionLogService.record(req, {
        action: AuditAction.UPDATE,
        entityType: 'TASK',
        entityId: taskId,
        description: `Updated task "${updatedTask.title}" in project "${project.name}"`,
        metadata: {
          projectId,
          taskId,
          before: {
            title: existingTask.title,
            status: existingTask.status,
            priority: existingTask.priority,
            assignedToId: existingTask.assignedToId,
          },
          after: {
            title: updatedTask.title,
            status: updatedTask.status,
            priority: updatedTask.priority,
            assignedToId: updatedTask.assignedToId,
          },
        },
      });

      req.flash('success', `Task "${updatedTask.title}" updated successfully.`);
      res.redirect(`/projects/${projectId}`);
    } catch (error) {
      projectLogger.error('Failed to update task', { error: String(error) });
      next(error);
    }
  };

  /**
   * Quickly update a task's status
   */
  updateTaskStatus = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const projectId = String(req.params.id);
      const taskId = String(req.params.taskId);
      const wantsJson = Boolean(req.xhr || req.headers.accept?.includes('application/json'));

      const outcome = await ProjectService.updateTaskStatus({
        user: req.user,
        tenantId: req.tenantId,
        projectId,
        taskId,
        nextStatusRaw: req.body?.status,
      });

      if (outcome.status === 'LOGIN_REQUIRED') {
        if (wantsJson) {
          res.status(outcome.httpStatus).json({ error: outcome.jsonError });
          return;
        }
        res.redirect('/auth/login');
        return;
      }

      if (outcome.status === 'PROJECT_NOT_FOUND') {
        if (wantsJson) {
          res.status(outcome.httpStatus).json({ error: outcome.jsonError });
          return;
        }
        req.flash('error', outcome.flashError);
        res.redirect('/projects');
        return;
      }

      if (outcome.status !== 'OK') {
        if (wantsJson) {
          res.status(outcome.httpStatus).json({ error: outcome.jsonError });
          return;
        }
        req.flash('error', outcome.flashError);
        res.redirect(`/projects/${projectId}`);
        return;
      }

      const { project, existingTask, updatedTask, statusLabel } = outcome;
      await ActionLogService.record(req, {
        action: AuditAction.UPDATE,
        entityType: 'TASK',
        entityId: taskId,
        description: `Changed task "${updatedTask.title}" status from ${existingTask.status} to ${updatedTask.status} in project "${project.name}"`,
        metadata: {
          projectId,
          taskId,
          previousStatus: existingTask.status,
          newStatus: updatedTask.status,
        },
      });

      if (wantsJson) {
        res.json({ success: true, task: updatedTask });
        return;
      }

      req.flash('success', `Task "${updatedTask.title}" marked as ${statusLabel}.`);
      res.redirect(`/projects/${projectId}`);
    } catch (error) {
      projectLogger.error('Failed to update task status', { error: String(error) });
      next(error);
    }
  };

  /**
   * Download the project's Gantt chart (PDF, PNG, JPEG, SVG, XLSX, CSV, JSON, MS Project XML)
   */
  exportGantt = async (req: Request, res: Response): Promise<void> => {
    const projectId = String(req.params.id);
    const format = String(req.query.format || 'pdf').toLowerCase() as GanttExportFormat;
    if (!GANTT_EXPORT_FORMATS.includes(format)) {
      res.status(400).json({ success: false, error: 'Unsupported export format.' });
      return;
    }

    try {
      const outcome = await ProjectService.getShowData({ user: req.user, tenantId: req.tenantId, projectId });
      if (outcome.status !== 'OK') {
        res.status(outcome.status === 'LOGIN_REQUIRED' ? 401 : 404).json({
          success: false,
          error: outcome.status === 'NOT_FOUND' ? outcome.error : 'Please sign in again.',
        });
        return;
      }

      const q = req.query;
      const str = (v: unknown) => (typeof v === 'string' ? v : '');
      const tz = parseInt(str(q.tz), 10);
      const file = await exportGantt(outcome.project, outcome.tasks, format, {
        zoom: str(q.zoom),
        status: str(q.status),
        assignee: str(q.assignee),
        search: str(q.q),
        showDeps: str(q.deps) !== '0',
        tzOffsetMin: Number.isFinite(tz) ? tz : 0,
        paper: str(q.paper),
      });

      await ActionLogService.record(req, {
        action: AuditAction.EXPORT,
        entityType: 'PROJECT',
        entityId: projectId,
        description: `Exported Gantt chart (${format.toUpperCase()}) for project "${outcome.project.name}"`,
        metadata: { projectId, format },
      }).catch(() => undefined);

      res.setHeader('Content-Type', file.mime);
      res.setHeader('Content-Disposition', buildContentDisposition('attachment', file.filename));
      res.setHeader('Content-Length', String(file.buffer.length));
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.end(file.buffer);
    } catch (error: any) {
      if (error instanceof GanttExportUnavailableError) {
        res.status(503).json({ success: false, error: error.message + ' Try SVG, Excel or CSV instead.' });
        return;
      }
      projectLogger.error('Failed to export Gantt chart', { error: String(error), projectId, format });
      res.status(500).json({ success: false, error: 'Could not generate the Gantt export. Please try again.' });
    }
  };

  /**
   * Update a task's Gantt schedule (startDate, dueDate, progressPct, dependsOnTaskId)
   */
  updateTaskSchedule = async (req: Request, res: Response): Promise<void> => {
    try {
      const projectId = String(req.params.id);
      const taskId = String(req.params.taskId);

      const outcome = await ProjectService.updateTaskSchedule({
        user: req.user,
        tenantId: req.tenantId,
        projectId,
        taskId,
        body: req.body || {},
      });

      if (outcome.status !== 'OK') {
        res.status(outcome.httpStatus).json({ success: false, error: outcome.jsonError });
        return;
      }

      const { project, existingTask, updatedTask } = outcome;
      await ActionLogService.record(req, {
        action: AuditAction.UPDATE,
        entityType: 'TASK',
        entityId: taskId,
        description: `Rescheduled task "${updatedTask.title}" on Gantt chart in project "${project.name}"`,
        metadata: {
          projectId,
          taskId,
          before: {
            startDate: existingTask.startDate,
            dueDate: existingTask.dueDate,
            progressPct: existingTask.progressPct,
            dependsOnTaskId: existingTask.dependsOnTaskId,
          },
          after: {
            startDate: updatedTask.startDate,
            dueDate: updatedTask.dueDate,
            progressPct: updatedTask.progressPct,
            dependsOnTaskId: updatedTask.dependsOnTaskId,
          },
        },
      });

      res.json({
        success: true,
        task: {
          id: updatedTask.id,
          title: updatedTask.title,
          status: updatedTask.status,
          priority: updatedTask.priority,
          startDate: updatedTask.startDate ? updatedTask.startDate.toISOString() : null,
          dueDate: updatedTask.dueDate ? updatedTask.dueDate.toISOString() : null,
          progressPct: updatedTask.progressPct,
          dependsOnTaskId: updatedTask.dependsOnTaskId || null,
        },
      });
    } catch (error: any) {
      projectLogger.error('Failed to update task schedule', { error: error?.message });
      res.status(500).json({ success: false, error: 'Failed to update task schedule.' });
    }
  };

  /**
   * Upload project document
   */
  uploadDocument = async (req: Request, res: Response, _next: NextFunction): Promise<void> => {
    try {
      const projectId = String(req.params.id);
      const outcome = await ProjectService.uploadDocument({
        user: req.user,
        tenantId: req.tenantId,
        projectId,
        file: req.file,
        documentNameRaw: req.body?.documentName,
      });

      if (outcome.status === 'LOGIN_REQUIRED') {
        res.redirect('/auth/login');
        return;
      }
      if (outcome.status === 'PROJECT_NOT_FOUND') {
        req.flash('error', outcome.error);
        res.redirect('/projects');
        return;
      }
      if (outcome.status !== 'OK') {
        req.flash('error', outcome.error);
        res.redirect(`/projects/${projectId}`);
        return;
      }

      await ActionLogService.record(req, {
        action: AuditAction.CREATE,
        entityType: 'PROJECT_DOCUMENT',
        entityId: projectId,
        description: `Uploaded file "${outcome.documentName}" to project`,
        metadata: {
          documentName: outcome.documentName,
          fileSize: outcome.fileSize,
          storageType: outcome.storageType,
          url: outcome.url,
        },
      });

      req.flash('success', `File "${outcome.documentName}" uploaded successfully.`);
      res.redirect(`/projects/${projectId}`);
    } catch (error: any) {
      projectLogger.error('Failed to upload project document', { error: String(error) });
      req.flash('error', error?.message || 'Failed to upload document.');
      res.redirect(`/projects/${req.params.id}`);
    }
  };

  /**
   * Stream project document inline for in-app preview
   */
  previewDocument = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const projectId = String(req.params.id);
      const docId = String(req.params.docId);
      const outcome = await ProjectService.buildDocumentPreviewResponse({
        user: req.user,
        tenantId: req.tenantId,
        projectId,
        docId,
      });

      if (!outcome.ok) {
        res.status(outcome.statusCode).send(outcome.error);
        return;
      }

      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'private, no-store');
      for (const [key, value] of Object.entries(outcome.headers)) {
        res.setHeader(key, value);
      }
      res.send(outcome.buffer);
    } catch (error) {
      projectLogger.error('Failed to preview project document', { error: String(error) });
      next(error);
    }
  };

  /**
   * Return structured JSON preview metadata/contents
   */
  previewDocumentData = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const projectId = String(req.params.id);
      const docId = String(req.params.docId);
      const outcome = await ProjectService.buildDocumentPreviewData({
        user: req.user,
        tenantId: req.tenantId,
        projectId,
        docId,
      });

      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'private, no-store');

      if (!outcome.ok) {
        res.status(outcome.statusCode).json({ error: outcome.error });
        return;
      }

      res.json(outcome.payload);
    } catch (error) {
      projectLogger.error('Failed to generate document preview data', { error: String(error) });
      next(error);
    }
  };

  /**
   * Download project document safely as an attachment
   */
  downloadDocument = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const projectId = String(req.params.id);
      const docId = String(req.params.docId);
      const outcome = await ProjectService.buildDocumentDownload({
        user: req.user,
        tenantId: req.tenantId,
        projectId,
        docId,
      });

      if (!outcome.ok) {
        req.flash('error', outcome.error);
        res.redirect(`/projects/${projectId}`);
        return;
      }

      res.setHeader('Content-Type', 'application/octet-stream');
      res.setHeader('Content-Disposition', outcome.contentDisposition);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'private, no-store');
      res.send(outcome.buffer);
    } catch (error) {
      projectLogger.error('Failed to download project document', { error: String(error) });
      next(error);
    }
  };

  /**
   * Delete project document
   */
  deleteDocument = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const projectId = String(req.params.id);
      const docId = String(req.params.docId);
      const outcome = await ProjectService.deleteDocument({
        user: req.user,
        tenantId: req.tenantId,
        projectId,
        docId,
      });

      if (outcome.status === 'LOGIN_REQUIRED') {
        res.redirect('/auth/login');
        return;
      }
      if (outcome.status === 'PROJECT_NOT_FOUND') {
        req.flash('error', outcome.error);
        res.redirect('/projects');
        return;
      }
      if (outcome.status === 'DOC_NOT_FOUND') {
        req.flash('error', outcome.error);
        res.redirect(`/projects/${projectId}`);
        return;
      }

      await ActionLogService.record(req, {
        action: AuditAction.DELETE,
        entityType: 'PROJECT_DOCUMENT',
        entityId: projectId,
        description: `Deleted document "${outcome.doc.name}" from project`,
        metadata: { docId, documentName: outcome.doc.name },
      });

      req.flash('success', 'Document deleted successfully.');
      res.redirect(`/projects/${projectId}`);
    } catch (error) {
      projectLogger.error('Failed to delete project document', { error: String(error) });
      next(error);
    }
  };

  /**
   * Assign a team member to the project
   */
  addMember = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const projectId = req.params.id as string;
      const outcome = await ProjectService.addMember({
        tenantId: req.tenantId,
        projectId,
        body: req.body || {},
      });

      if (outcome.status === 'PROJECT_NOT_FOUND') {
        req.flash('error', outcome.error);
        res.redirect('/projects');
        return;
      }
      if (outcome.status === 'VALIDATION_ERROR') {
        req.flash('error', outcome.error);
        res.redirect(`/projects/${projectId}`);
        return;
      }

      await ActionLogService.record(req, {
        action: AuditAction.CREATE,
        entityType: 'PROJECT_MEMBER',
        entityId: projectId,
        description: `Assigned ${outcome.user.first_name} ${outcome.user.last_name} to project "${outcome.project.name}"`,
        metadata: { projectId, userId: outcome.user.id, roleInProject: outcome.roleInProject },
      });

      await ProjectCollaborationService.logDirectAssignment({
        user: req.user,
        project: outcome.project,
        assignee: outcome.user,
        roleInProject: outcome.roleInProject || 'Contributor',
      });

      req.flash(
        'success',
        `${outcome.user.first_name} ${outcome.user.last_name} assigned to project successfully.`
      );
      res.redirect(`/projects/${projectId}`);
    } catch (error) {
      projectLogger.error('Failed to add project member', { error: String(error) });
      next(error);
    }
  };

  /**
   * Remove a member from the project
   */
  removeMember = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const projectId = req.params.id as string;
      const memberId = req.params.memberId as string;
      const outcome = await ProjectCollaborationService.removeParticipant({
        user: req.user,
        tenantId: req.tenantId,
        projectId,
        userId: memberId,
      });

      if (outcome.status !== 'OK') {
        req.flash('error', outcome.error);
        res.redirect(`/projects/${projectId}`);
        return;
      }

      await ActionLogService.record(req, {
        action: AuditAction.DELETE,
        entityType: 'PROJECT_MEMBER',
        entityId: projectId,
        description: `Removed ${outcome.name} from project "${outcome.project.name}"`,
        metadata: { projectId, memberId },
      });

      req.flash('success', `${outcome.name} no longer has access to this project.`);
      res.redirect(`/projects/${projectId}${req.body?.returnTab === 'access' ? '#access' : ''}`);
    } catch (error) {
      projectLogger.error('Failed to remove project member', { error: String(error) });
      next(error);
    }
  };

  /**
   * Invite people to the project by email (team members or clients, any account on the platform)
   */
  createInvites = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const projectId = String(req.params.id);
      const body = req.body || {};
      const outcome = await ProjectCollaborationService.createInvites({
        user: req.user,
        tenantId: req.tenantId,
        projectId,
        emails: body.emails,
        accessRole: body.accessRole,
        roleInProject: body.roleInProject,
        message: body.message,
        sendEmail: body.linkOnly !== 'on',
      });

      if (outcome.status !== 'OK') {
        req.flash('error', outcome.error || 'Could not send invitations.');
      } else {
        if (outcome.created.length) {
          await ActionLogService.record(req, {
            action: AuditAction.CREATE,
            entityType: 'PROJECT_INVITE',
            entityId: projectId,
            description: `Invited ${outcome.created.map((c) => c.email).join(', ')} to the project`,
            metadata: { projectId, emails: outcome.created.map((c) => c.email), accessRole: body.accessRole },
          });
          req.flash(
            'success',
            body.linkOnly === 'on'
              ? `Invitation link created for ${outcome.created.map((c) => c.email).join(', ')}. Copy it from the invitations list.`
              : `Invitation sent to ${outcome.created.map((c) => c.email).join(', ')}.`
          );
        }
        if (outcome.skipped.length) {
          req.flash('warning', 'Not invited: ' + outcome.skipped.map((s) => `${s.email} (${s.reason})`).join('; '));
        }
      }
      res.redirect(`/projects/${projectId}#access`);
    } catch (error) {
      projectLogger.error('Failed to create project invites', { error: String(error) });
      next(error);
    }
  };

  resendInvite = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const projectId = String(req.params.id);
      const outcome = await ProjectCollaborationService.resendInvite({
        user: req.user,
        tenantId: req.tenantId,
        projectId,
        inviteId: String(req.params.inviteId),
      });
      if (outcome.status === 'OK') {
        req.flash('success', `Invitation resent to ${outcome.invite.email}.`);
      } else {
        req.flash('error', outcome.error);
      }
      res.redirect(`/projects/${projectId}#access`);
    } catch (error) {
      projectLogger.error('Failed to resend project invite', { error: String(error) });
      next(error);
    }
  };

  revokeInvite = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const projectId = String(req.params.id);
      const outcome = await ProjectCollaborationService.revokeInvite({
        user: req.user,
        tenantId: req.tenantId,
        projectId,
        inviteId: String(req.params.inviteId),
      });
      if (outcome.status === 'OK') {
        await ActionLogService.record(req, {
          action: AuditAction.DELETE,
          entityType: 'PROJECT_INVITE',
          entityId: outcome.invite.id,
          description: `Revoked project invitation for ${outcome.invite.email}`,
          metadata: { projectId },
        });
        req.flash('success', `Invitation for ${outcome.invite.email} revoked. The link no longer works.`);
      } else {
        req.flash('error', outcome.error);
      }
      res.redirect(`/projects/${projectId}#access`);
    } catch (error) {
      projectLogger.error('Failed to revoke project invite', { error: String(error) });
      next(error);
    }
  };

  respondToProposal = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const projectId = String(req.params.id);
      const outcome = await ProjectCollaborationService.respondToProposal({
        user: req.user,
        tenantId: req.tenantId,
        projectId,
        feedbackId: String(req.params.feedbackId),
        decision: req.body?.decision,
        response: req.body?.response,
      });
      if (outcome.status === 'OK') {
        req.flash('success', `Proposal ${outcome.decision === 'ACCEPTED' ? 'accepted' : 'declined'}. The client has been notified.`);
      } else {
        req.flash('error', outcome.error);
      }
      res.redirect(`/projects/${projectId}#client`);
    } catch (error) {
      projectLogger.error('Failed to respond to change proposal', { error: String(error) });
      next(error);
    }
  };

  markFeedbackRead = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const projectId = String(req.params.id);
      const access = await ProjectService.verifyProjectAccess({ user: req.user, tenantId: req.tenantId, projectId });
      if (access.project) await ProjectCollaborationService.markFeedbackRead(projectId);
      res.redirect(`/projects/${projectId}#client`);
    } catch (error) {
      next(error);
    }
  };

  /**
   * Delete a task from the project with persistent audit logging
   */
  deleteTask = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const projectId = req.params.id as string;
      const taskId = req.params.taskId as string;
      const prep = await ProjectService.findTaskForDeletion({
        user: req.user,
        tenantId: req.tenantId,
        projectId,
        taskId,
      });

      if (prep.status === 'PROJECT_NOT_FOUND') {
        req.flash('error', prep.error);
        res.redirect('/projects');
        return;
      }
      if (prep.status === 'TASK_NOT_FOUND') {
        req.flash('error', prep.error);
        res.redirect(`/projects/${projectId}`);
        return;
      }

      const { project, task } = prep;
      await ActionLogService.record(req, {
        action: AuditAction.DELETE,
        entityType: 'TASK',
        entityId: taskId,
        description: `Deleted task "${task.title}" in project "${project.name}"`,
        metadata: {
          taskId,
          title: task.title,
          description: task.description,
          projectId,
          projectName: project.name,
          priority: task.priority,
          status: task.status,
          assignedToId: task.assigned_to_id,
          estimatedHours: task.estimated_hours,
          dueDate: task.due_date,
        },
      });

      await ProjectService.deleteVerifiedTask(taskId);
      req.flash('success', `Task "${task.title}" deleted successfully. Audit trail preserved.`);
      res.redirect(`/projects/${projectId}`);
    } catch (error) {
      projectLogger.error('Failed to delete task', { error: String(error) });
      next(error);
    }
  };

  /**
   * Delete a project with persistent audit logging
   */
  deleteProject = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const projectId = req.params.id as string;
      const prep = await ProjectService.prepareProjectDeletion({
        user: req.user,
        tenantId: req.tenantId,
        projectId,
      });

      if (prep.status === 'PROJECT_NOT_FOUND') {
        req.flash('error', prep.error);
        res.redirect('/projects');
        return;
      }

      const { project, summary } = prep;
      await ActionLogService.record(req, {
        action: AuditAction.DELETE,
        entityType: 'PROJECT',
        entityId: projectId,
        description: `Deleted project "${project.name}" (${project.code})`,
        metadata: {
          projectId,
          name: project.name,
          code: project.code,
          clientId: project.client_id,
          budget: project.budget,
          status: project.status,
          startDate: project.start_date,
          endDate: project.end_date,
          taskCount: summary.taskCount,
          documentCount: summary.documentCount,
          memberCount: summary.memberCount,
        },
      });

      await ProjectService.executeProjectDeletion(projectId, summary.documentUrls);
      req.flash('success', `Project "${project.name}" deleted successfully. Audit trail preserved.`);
      res.redirect('/projects');
    } catch (error) {
      projectLogger.error('Failed to delete project', { error: String(error) });
      next(error);
    }
  };
}

export default new ProjectController();
