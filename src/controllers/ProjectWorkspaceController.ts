// ══════════════════════════════════════════════════════════════════════
// Project Workspace Controller - Thin HTTP Layer
//  - /invite/:token     review, accept, decline, or sign up from an invitation
//  - /workspace         projects shared with the signed-in user
//  - /workspace/projects/:id   the client / outside-collaborator project view
// Delegates all business logic to ProjectCollaborationService.
// ══════════════════════════════════════════════════════════════════════

import { Request, Response, NextFunction } from 'express';
import { AuditAction } from '../models/types';
import { ProjectCollaborationService } from '../services/projectCollaboration.service';
import { AssetService } from '../services/asset.service';
import ActionLogService from '../services/actionLog.service';
import logger from '../utils/logger';

const wsLogger = logger.child('ProjectWorkspaceController');

function regenerateSession(req: Request): Promise<void> {
  return new Promise((resolve, reject) => {
    req.session.regenerate((err) => (err ? reject(err) : resolve()));
  });
}

function tokenParam(req: Request): string {
  return String(req.params.token || '');
}

export class ProjectWorkspaceController {
  // ──────────────────────────────────────────────
  // Invitations
  // ──────────────────────────────────────────────

  showInvite = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const token = tokenParam(req);
      const { state, invite, hasAccount } = await ProjectCollaborationService.getInviteByToken(token);
      const currentUser = req.user || null;
      const emailMatches =
        Boolean(currentUser && invite) &&
        String(currentUser!.email).toLowerCase() === String(invite.email).toLowerCase();

      if (!currentUser && state === 'VALID') {
        // Come back here after signing in (password or Google).
        req.session.returnTo = `/invite/${encodeURIComponent(token)}`;
      }

      res.render('pages/workspace/invite', {
        title: invite ? `Invitation: ${invite.project_name}` : 'Invitation',
        layout: 'layouts/auth',
        state,
        invite,
        token,
        hasAccount,
        signedInUser: currentUser,
        emailMatches,
      });
    } catch (error) {
      wsLogger.error('Failed to show invitation', { error: String(error) });
      next(error);
    }
  };

  acceptInvite = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const token = tokenParam(req);
      const outcome = await ProjectCollaborationService.acceptInvite({ user: req.user, token });
      if (outcome.status !== 'OK') {
        req.flash('error', outcome.error || 'Could not accept the invitation.');
        res.redirect(`/invite/${encodeURIComponent(token)}`);
        return;
      }
      await ActionLogService.record(req, {
        action: AuditAction.CREATE,
        entityType: 'PROJECT_MEMBER',
        entityId: outcome.projectId,
        description: `Accepted the invitation to project "${outcome.projectName}"`,
      });
      req.flash('success', `Welcome to ${outcome.projectName}! You now have access to this project.`);
      res.redirect(outcome.redirectTo || '/workspace');
    } catch (error) {
      wsLogger.error('Failed to accept invitation', { error: String(error) });
      next(error);
    }
  };

  declineInvite = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const token = tokenParam(req);
      const outcome = await ProjectCollaborationService.declineInvite({ user: req.user || null, token });
      if (outcome.status === 'OK') {
        req.flash('info', `You declined the invitation to ${outcome.projectName}.`);
        res.redirect(req.user ? '/workspace' : '/auth/login');
        return;
      }
      req.flash('error', 'This invitation can no longer be declined.');
      res.redirect(`/invite/${encodeURIComponent(token)}`);
    } catch (error) {
      next(error);
    }
  };

  /** Sign up from an invitation (no account yet), then join the project straight away. */
  registerFromInvite = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const token = tokenParam(req);
    try {
      const reg = await ProjectCollaborationService.registerInvitee({ token, body: req.body || {} });
      if (reg.status !== 'OK' || !reg.user) {
        req.flash('error', reg.error || 'Could not create your account.');
        if (reg.status === 'ACCOUNT_EXISTS') req.session.returnTo = `/invite/${encodeURIComponent(token)}`;
        res.redirect(reg.status === 'ACCOUNT_EXISTS' ? '/auth/login' : `/invite/${encodeURIComponent(token)}`);
        return;
      }

      await regenerateSession(req);
      req.session.userId = reg.user.id;
      req.session.tenantId = null;
      req.session.role = reg.user.role;
      req.user = {
        id: reg.user.id,
        tenantId: null,
        email: reg.user.email,
        firstName: reg.user.firstName,
        lastName: reg.user.lastName,
        role: reg.user.role,
      } as any;

      const outcome = await ProjectCollaborationService.acceptInvite({ user: req.user, token });
      if (outcome.status !== 'OK') {
        req.flash('error', outcome.error || 'Your account was created, but the invitation could not be accepted.');
        res.redirect('/workspace');
        return;
      }
      await ActionLogService.record(req, {
        action: AuditAction.CREATE,
        entityType: 'USER',
        entityId: reg.user.id,
        description: `Created an account from an invitation and joined project "${outcome.projectName}"`,
      });
      req.flash('success', `Welcome, ${reg.user.firstName}! You've joined ${outcome.projectName}.`);
      res.redirect(outcome.redirectTo || '/workspace');
    } catch (error) {
      wsLogger.error('Failed to register from invitation', { error: String(error) });
      next(error);
    }
  };

  // ──────────────────────────────────────────────
  // Workspace
  // ──────────────────────────────────────────────

  home = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const data = await ProjectCollaborationService.getWorkspaceHome(req.user);
      res.render('pages/workspace/index', {
        title: 'Shared projects',
        projects: data.projects,
        pendingInvites: data.pendingInvites,
      });
    } catch (error) {
      next(error);
    }
  };

  /** Pending invitations are opened from here; the token never leaves the server. */
  openPendingInvite = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const outcome = await ProjectCollaborationService.acceptInviteById({
        user: req.user,
        inviteId: String(req.params.inviteId),
        decision: req.body?.decision,
      });
      if (outcome.status === 'OK') {
        req.flash(outcome.declined ? 'info' : 'success', outcome.message);
        res.redirect(outcome.redirectTo || '/workspace');
        return;
      }
      req.flash('error', outcome.message);
      res.redirect('/workspace');
    } catch (error) {
      next(error);
    }
  };

  showProject = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const projectId = String(req.params.id);
      const data = await ProjectCollaborationService.getWorkspaceData({ user: req.user, projectId });
      if (data.status === 'STAFF') {
        res.redirect(`/projects/${projectId}`);
        return;
      }
      if (data.status !== 'OK') {
        req.flash('error', 'That project is not shared with you, or your access was removed.');
        res.redirect('/workspace');
        return;
      }
      // Clients see the equipment they issued that is on this project.
      let clientEquipment: any[] = [];
      if (data.accessKind === 'CLIENT') {
        const proj: any = data.project;
        clientEquipment = await AssetService.clientEquipmentOnProject(proj.id, proj.tenant_id || proj.tenantId, proj.client_id || proj.clientId).catch(() => []);
      }
      res.render('pages/workspace/project', {
        title: data.project.name,
        ...data,
        clientEquipment,
      });
    } catch (error) {
      wsLogger.error('Failed to show workspace project', { error: String(error) });
      next(error);
    }
  };

  postNote = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    await this.submitFeedback(req, res, next, 'NOTE');
  };

  postProposal = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    await this.submitFeedback(req, res, next, 'CHANGE_REQUEST');
  };

  private async submitFeedback(
    req: Request,
    res: Response,
    next: NextFunction,
    kind: 'NOTE' | 'CHANGE_REQUEST'
  ): Promise<void> {
    try {
      const projectId = String(req.params.id);
      const outcome = await ProjectCollaborationService.submitFeedback({
        user: req.user,
        projectId,
        kind,
        body: req.body || {},
      });
      if (outcome.status === 'OK') {
        req.flash('success', kind === 'CHANGE_REQUEST' ? 'Your proposal was sent to the project team.' : 'Your note was sent to the project team.');
      } else {
        req.flash('error', outcome.error || 'Could not submit.');
      }
      const anchor = req.body?.taskId ? 'milestones' : 'feedback';
      res.redirect(`/workspace/projects/${projectId}#${anchor}`);
    } catch (error) {
      next(error);
    }
  }

  updateTaskStatus = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const projectId = String(req.params.id);
      const outcome = await ProjectCollaborationService.updateOwnTaskStatus({
        user: req.user,
        projectId,
        taskId: String(req.params.taskId),
        status: req.body?.status,
      });
      if (outcome.status === 'OK') req.flash('success', 'Milestone updated.');
      else req.flash('error', outcome.error);
      res.redirect(`/workspace/projects/${projectId}#milestones`);
    } catch (error) {
      next(error);
    }
  };

  downloadDocument = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const projectId = String(req.params.id);
      const result = await ProjectCollaborationService.buildWorkspaceDocumentDownload({
        user: req.user,
        projectId,
        docId: String(req.params.docId),
      });
      if (!result.ok) {
        req.flash('error', result.error);
        res.redirect(`/workspace/projects/${projectId}#documents`);
        return;
      }
      res.setHeader('Content-Type', 'application/octet-stream');
      res.setHeader('Content-Disposition', result.contentDisposition);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.send(result.buffer);
    } catch (error) {
      next(error);
    }
  };
}

export default new ProjectWorkspaceController();
