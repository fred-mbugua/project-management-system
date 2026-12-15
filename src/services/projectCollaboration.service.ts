// ══════════════════════════════════════════════════════════════════════
// Project Collaboration Service
// Email invitations (team members & clients, any account on the platform),
// invite acceptance, the shared project workspace, client feedback and the
// per-project invite history / participation log.
//
// Access model
//  - STAFF:  users of the project's own tenant (existing /projects rules apply)
//  - MEMBER: invited collaborators from outside the tenant; read access in the
//            workspace, and may update the status of milestones assigned to them
//  - CLIENT: comment-only; follow progress, post notes / milestone notes /
//            change proposals, and view, pay and download the project's invoices
// ══════════════════════════════════════════════════════════════════════

import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import appConfig from '../config/app';
import logger from '../utils/logger';
import { encryptSecret, decryptSecret } from '../utils/crypto';
import { isPlausibleEmail } from '../utils/emailAddress';
import { JobQueue } from '../queue/jobQueue';
import { emailService } from './email.service';
import { UserNotificationService } from './userNotification.service';
import { ProjectService } from './project.service';
import storageService from './storage.service';
import { hasModulePermission, isAssignedProjectsOnly } from '../middleware/rbac';
import { UserModel, ProjectModel, ClientModel, TaskModel, UserRole, TaskStatus } from '../models';
import {
  ProjectInviteModel,
  ProjectParticipantModel,
  ProjectActivityModel,
  ProjectFeedbackModel,
  ProjectWorkspaceModel,
  ProjectAccessRole,
} from '../models/projectCollaboration.model';
import { classifyFile, buildContentDisposition } from '../utils/filePreview';

const collabLogger = logger.child('ProjectCollaboration');

export const INVITE_TTL_DAYS = 14;
const MAX_INVITES_PER_REQUEST = 20;
const MAX_NOTE_LENGTH = 5000;
const MAX_TITLE_LENGTH = 200;

export type WorkspaceAccessKind = 'NONE' | 'STAFF' | 'MEMBER' | 'CLIENT';

export interface WorkspaceAccess {
  kind: WorkspaceAccessKind;
  project: any | null;
  membership: any | null;
}

export type InviteState = 'VALID' | 'NOT_FOUND' | 'EXPIRED' | 'REVOKED' | 'ACCEPTED' | 'DECLINED' | 'UNAVAILABLE';

const ACTIVITY_LABELS: Record<string, string> = {
  INVITE_SENT: 'Invitation sent',
  INVITE_RESENT: 'Invitation resent',
  INVITE_ACCEPTED: 'Invitation accepted',
  INVITE_DECLINED: 'Invitation declined',
  INVITE_REVOKED: 'Invitation revoked',
  MEMBER_ADDED: 'Added to project',
  MEMBER_JOINED: 'Joined project',
  MEMBER_REMOVED: 'Access removed',
  CLIENT_NOTE: 'Client note',
  CLIENT_MILESTONE_NOTE: 'Milestone note',
  CHANGE_PROPOSED: 'Change proposed',
  PROPOSAL_ACCEPTED: 'Proposal accepted',
  PROPOSAL_DECLINED: 'Proposal declined',
  MILESTONE_STATUS: 'Milestone updated',
};

function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token, 'utf8').digest('hex');
}

function newToken(): { token: string; hash: string; enc: string | null } {
  const token = crypto.randomBytes(32).toString('base64url');
  let enc: string | null = null;
  try {
    enc = encryptSecret(token);
  } catch (err: any) {
    // Without an encryption key the link can still be emailed; it just cannot be copied later.
    collabLogger.warn('Could not encrypt invite token; copy-link will be unavailable', { error: err?.message });
  }
  return { token, hash: hashToken(token), enc };
}

function baseUrl(): string {
  return (process.env.APP_URL || appConfig.appUrl || 'http://localhost:3000').replace(/\/$/, '');
}

export function buildInviteUrl(token: string): string {
  return `${baseUrl()}/invite/${encodeURIComponent(token)}`;
}

function inviteExpiry(): Date {
  return new Date(Date.now() + INVITE_TTL_DAYS * 24 * 60 * 60 * 1000);
}

function fullName(first?: string | null, last?: string | null, fallback: string = ''): string {
  return `${first || ''} ${last || ''}`.trim() || fallback;
}

function actorName(user: any): string | null {
  if (!user) return null;
  return fullName(user.firstName, user.lastName, user.email || null);
}

function cleanText(raw: unknown, max: number): string {
  return typeof raw === 'string' ? raw.replace(/\r\n/g, '\n').trim().slice(0, max) : '';
}

function normalizeAccessRole(raw: unknown): ProjectAccessRole {
  return String(raw || '').toUpperCase() === 'CLIENT' ? 'CLIENT' : 'MEMBER';
}

/** Split a free-text list of addresses (comma, semicolon, space or newline separated). */
export function parseEmailList(raw: unknown): { valid: string[]; invalid: string[] } {
  const parts = String(Array.isArray(raw) ? raw.join(',') : raw || '')
    .split(/[\s,;]+/)
    .map((p) => p.trim().toLowerCase())
    .filter(Boolean);
  const valid: string[] = [];
  const invalid: string[] = [];
  for (const p of Array.from(new Set(parts))) {
    (isPlausibleEmail(p) ? valid : invalid).push(p);
  }
  return { valid, invalid };
}

function describeInviteState(invite: any | null): InviteState {
  if (!invite) return 'NOT_FOUND';
  if (invite.tenant_is_active === false) return 'UNAVAILABLE';
  if (invite.status === 'REVOKED') return 'REVOKED';
  if (invite.status === 'ACCEPTED') return 'ACCEPTED';
  if (invite.status === 'DECLINED') return 'DECLINED';
  if (new Date(invite.expires_at).getTime() < Date.now()) return 'EXPIRED';
  return 'VALID';
}

export class ProjectCollaborationService {
  // ──────────────────────────────────────────────
  // Access resolution
  // ──────────────────────────────────────────────

  static async resolveWorkspaceAccess(user: any, projectId: string): Promise<WorkspaceAccess> {
    const project = await ProjectWorkspaceModel.findProjectWithTenant(projectId);
    if (!project || !user) return { kind: 'NONE', project: null, membership: null };

    if (user.role === UserRole.SUPER_ADMIN) return { kind: 'STAFF', project, membership: null };

    const membership = await ProjectParticipantModel.findMembership(projectId, user.id);
    const sameTenant = Boolean(user.tenantId) && user.tenantId === project.tenant_id;

    if (membership && (membership.access_role === 'CLIENT' || user.role === UserRole.CLIENT_PORTAL)) {
      if (!project.tenant_is_active) return { kind: 'NONE', project: null, membership: null };
      return { kind: 'CLIENT', project, membership };
    }
    if (sameTenant) {
      // Internal clients without membership see nothing; staff fall back to the normal project rules.
      if (user.role === UserRole.CLIENT_PORTAL) return { kind: 'NONE', project: null, membership: null };
      return { kind: 'STAFF', project, membership };
    }
    if (membership) {
      if (!project.tenant_is_active) return { kind: 'NONE', project: null, membership: null };
      return { kind: 'MEMBER', project, membership };
    }
    return { kind: 'NONE', project: null, membership: null };
  }

  /** Tenant owners and anyone with Projects=manage in the project's tenant (and project scope). */
  static async canManageAccess(user: any, project: any): Promise<boolean> {
    if (!user || !project) return false;
    if (user.role === UserRole.SUPER_ADMIN) return true;
    if (user.tenantId !== project.tenant_id) return false;
    if (!hasModulePermission(user, 'projects', 'manage')) return false;
    if (isAssignedProjectsOnly(user)) {
      return ProjectModel.isUserAssignedToProject(project.id, user.id);
    }
    return true;
  }

  private static async requireManager(params: { user: any; tenantId?: string; projectId: string }) {
    const access = await ProjectService.verifyProjectAccess(params);
    if (!access.project) {
      return { ok: false as const, error: access.denied ? 'You do not have access to this project.' : 'Project not found.' };
    }
    if (!(await this.canManageAccess(params.user, access.project))) {
      return { ok: false as const, error: 'Only tenant admins and project managers can manage project access.' };
    }
    return { ok: true as const, project: access.project };
  }

  private static async log(params: {
    project: any;
    actor: any | null;
    eventType: string;
    description: string;
    subjectEmail?: string | null;
    subjectUserId?: string | null;
    metadata?: Record<string, any> | null;
  }): Promise<void> {
    try {
      await ProjectActivityModel.log({
        tenantId: params.project.tenant_id,
        projectId: params.project.id,
        actorId: params.actor?.id || null,
        actorName: actorName(params.actor),
        eventType: params.eventType,
        subjectEmail: params.subjectEmail || null,
        subjectUserId: params.subjectUserId || null,
        description: params.description,
        metadata: params.metadata || null,
      });
    } catch (err: any) {
      collabLogger.warn('Failed to write project activity', { projectId: params.project?.id, error: err?.message });
    }
  }

  // ──────────────────────────────────────────────
  // Sending invites
  // ──────────────────────────────────────────────

  /**
   * Invite one or more people by email. Existing accounts (from any tenant) also get an
   * in-app notification; everyone gets an email with the accept link.
   */
  static async createInvites(params: {
    user: any;
    tenantId?: string;
    projectId: string;
    emails: unknown;
    accessRole: unknown;
    roleInProject?: unknown;
    message?: unknown;
    sendEmail?: boolean;
    preauthorizedProject?: any;
  }): Promise<{
    status: 'OK' | 'FORBIDDEN' | 'VALIDATION_ERROR';
    error?: string;
    created: Array<{ email: string; id: string; link: string }>;
    skipped: Array<{ email: string; reason: string }>;
  }> {
    let project = params.preauthorizedProject || null;
    if (!project) {
      const gate = await this.requireManager(params);
      if (!gate.ok) return { status: 'FORBIDDEN', error: gate.error, created: [], skipped: [] };
      project = gate.project;
    }

    const accessRole = normalizeAccessRole(params.accessRole);
    const roleInProject =
      cleanText(params.roleInProject, 100) || (accessRole === 'CLIENT' ? 'Client' : 'Contributor');
    const message = cleanText(params.message, 1000) || null;
    const { valid, invalid } = parseEmailList(params.emails);

    const skipped: Array<{ email: string; reason: string }> = invalid.map((email) => ({
      email,
      reason: 'not a valid email address',
    }));
    if (valid.length === 0) {
      return {
        status: 'VALIDATION_ERROR',
        error: invalid.length ? 'None of the email addresses are valid.' : 'Enter at least one email address.',
        created: [],
        skipped,
      };
    }
    if (valid.length > MAX_INVITES_PER_REQUEST) {
      return {
        status: 'VALIDATION_ERROR',
        error: `You can invite up to ${MAX_INVITES_PER_REQUEST} people at a time.`,
        created: [],
        skipped,
      };
    }

    const created: Array<{ email: string; id: string; link: string }> = [];
    for (const email of valid) {
      if (params.user?.email && email === String(params.user.email).toLowerCase()) {
        skipped.push({ email, reason: 'you cannot invite yourself' });
        continue;
      }

      const existingUser = await UserModel.findByEmail(email);
      if (existingUser) {
        if (!existingUser.isActive) {
          skipped.push({ email, reason: 'this account is deactivated' });
          continue;
        }
        if (existingUser.role === UserRole.SUPER_ADMIN) {
          skipped.push({ email, reason: 'platform administrators already have access' });
          continue;
        }
        const membership = await ProjectParticipantModel.findMembership(project.id, existingUser.id);
        if (membership) {
          skipped.push({ email, reason: 'already has access to this project' });
          continue;
        }
        if (
          accessRole === 'CLIENT' &&
          existingUser.tenantId === project.tenant_id &&
          existingUser.role !== UserRole.CLIENT_PORTAL
        ) {
          skipped.push({ email, reason: 'is on your team; invite them as a team member instead' });
          continue;
        }
      }

      if (await ProjectInviteModel.findPendingByEmail(project.id, email)) {
        skipped.push({ email, reason: 'already has a pending invitation (use Resend)' });
        continue;
      }

      const tok = newToken();
      let invite: any;
      try {
        invite = await ProjectInviteModel.create({
          tenantId: project.tenant_id,
          projectId: project.id,
          email,
          invitedUserId: existingUser?.id || null,
          accessRole,
          roleInProject,
          message,
          tokenHash: tok.hash,
          tokenEnc: tok.enc,
          invitedById: params.user?.id || null,
          expiresAt: inviteExpiry(),
        });
      } catch (err: any) {
        if (err?.code === '23505') {
          skipped.push({ email, reason: 'already has a pending invitation (use Resend)' });
          continue;
        }
        throw err;
      }

      if (params.sendEmail !== false) {
        await ProjectInviteModel.recordSend(invite.id, { expiresAt: new Date(invite.expires_at) });
        JobQueue.dispatch('email.projectInvite', { inviteId: invite.id });
      }
      if (existingUser) {
        JobQueue.dispatch('notify.projectInvite', { inviteId: invite.id });
      }

      await this.log({
        project,
        actor: params.user,
        eventType: 'INVITE_SENT',
        subjectEmail: email,
        subjectUserId: existingUser?.id || null,
        description: `Invited ${email} as ${accessRole === 'CLIENT' ? 'a client' : roleInProject}${
          params.sendEmail === false ? ' (link only, no email)' : ''
        }`,
        metadata: { inviteId: invite.id, accessRole, roleInProject, existingAccount: Boolean(existingUser) },
      });

      created.push({ email, id: invite.id, link: buildInviteUrl(tok.token) });
    }

    return { status: 'OK', created, skipped };
  }

  static async resendInvite(params: { user: any; tenantId?: string; projectId: string; inviteId: string }) {
    const gate = await this.requireManager(params);
    if (!gate.ok) return { status: 'FORBIDDEN' as const, error: gate.error };

    const invite = await ProjectInviteModel.findForProject(params.inviteId, gate.project.id);
    if (!invite || invite.status !== 'PENDING') {
      return { status: 'NOT_FOUND' as const, error: 'Only pending invitations can be resent.' };
    }

    // Rotate the token only if the stored copy cannot be read back (e.g. the encryption key changed).
    const existing = invite.token_enc ? decryptSecret(invite.token_enc) : null;
    const rotated = existing ? null : newToken();
    await ProjectInviteModel.recordSend(invite.id, {
      expiresAt: inviteExpiry(),
      tokenHash: rotated?.hash,
      tokenEnc: rotated ? rotated.enc : undefined,
    });
    JobQueue.dispatch('email.projectInvite', { inviteId: invite.id });
    if (invite.invited_user_id) JobQueue.dispatch('notify.projectInvite', { inviteId: invite.id });

    await this.log({
      project: gate.project,
      actor: params.user,
      eventType: 'INVITE_RESENT',
      subjectEmail: invite.email,
      subjectUserId: invite.invited_user_id,
      description: `Resent the invitation to ${invite.email} (valid for another ${INVITE_TTL_DAYS} days)`,
      metadata: { inviteId: invite.id, tokenRotated: Boolean(rotated) },
    });
    return { status: 'OK' as const, invite };
  }

  static async revokeInvite(params: { user: any; tenantId?: string; projectId: string; inviteId: string }) {
    const gate = await this.requireManager(params);
    if (!gate.ok) return { status: 'FORBIDDEN' as const, error: gate.error };

    const revoked = await ProjectInviteModel.markRevoked(params.inviteId, gate.project.id, params.user?.id || null);
    if (!revoked) return { status: 'NOT_FOUND' as const, error: 'That invitation is no longer pending.' };

    await this.log({
      project: gate.project,
      actor: params.user,
      eventType: 'INVITE_REVOKED',
      subjectEmail: revoked.email,
      subjectUserId: revoked.invited_user_id,
      description: `Revoked the invitation to ${revoked.email}`,
      metadata: { inviteId: revoked.id },
    });
    return { status: 'OK' as const, invite: revoked };
  }

  /** Remove someone's project access (team member, external collaborator or client). */
  static async removeParticipant(params: { user: any; tenantId?: string; projectId: string; userId: string }) {
    const gate = await this.requireManager(params);
    if (!gate.ok) return { status: 'FORBIDDEN' as const, error: gate.error };

    const membership = await ProjectParticipantModel.findMembership(gate.project.id, params.userId);
    const person = await UserModel.findById(params.userId);
    const removed = await ProjectParticipantModel.removeParticipant(gate.project.id, params.userId);
    if (!removed) return { status: 'NOT_FOUND' as const, error: 'That person does not have access to this project.' };

    const name = person ? fullName(person.firstName, person.lastName, person.email) : 'A participant';
    await this.log({
      project: gate.project,
      actor: params.user,
      eventType: 'MEMBER_REMOVED',
      subjectEmail: person?.email || null,
      subjectUserId: params.userId,
      description: `Removed ${name}${membership?.access_role === 'CLIENT' ? ' (client)' : ''} from the project`,
      metadata: { accessRole: membership?.access_role || null },
    });
    return { status: 'OK' as const, project: gate.project, name };
  }

  /** Log a direct (non-invite) team assignment from the existing "Assign team member" flow. */
  static async logDirectAssignment(params: { user: any; project: any; assignee: any; roleInProject: string }) {
    const name = fullName(params.assignee?.first_name, params.assignee?.last_name, params.assignee?.email || 'A team member');
    await this.log({
      project: params.project,
      actor: params.user,
      eventType: 'MEMBER_ADDED',
      subjectEmail: params.assignee?.email || null,
      subjectUserId: params.assignee?.id || null,
      description: `Assigned ${name} as ${params.roleInProject || 'Contributor'}`,
    });
  }

  // ──────────────────────────────────────────────
  // Background delivery
  // ──────────────────────────────────────────────

  static async deliverInviteEmail(
    inviteId: string
  ): Promise<{ ok: boolean; transient?: boolean; error?: string }> {
    const invite = await ProjectInviteModel.findByIdWithContext(inviteId);
    if (!invite || invite.status !== 'PENDING') return { ok: true }; // revoked/accepted meanwhile: nothing to send
    const token = invite.token_enc ? decryptSecret(invite.token_enc) : null;
    if (!token) return { ok: false, transient: false, error: 'Invite link token is unavailable; resend the invitation.' };

    const existing = await UserModel.findByEmail(invite.email);
    const inviterName = fullName(invite.inviter_first_name, invite.inviter_last_name, invite.tenant_name);
    const html = emailService.generateProjectInviteEmailHtml({
      tenantName: invite.tenant_name,
      inviterName,
      projectName: invite.project_name,
      projectCode: invite.project_code,
      accessRole: invite.access_role === 'CLIENT' ? 'CLIENT' : 'MEMBER',
      roleInProject: invite.role_in_project,
      message: invite.message,
      acceptUrl: buildInviteUrl(token),
      expiresOnFormatted: new Date(invite.expires_at).toLocaleDateString('en-KE', { dateStyle: 'medium' }),
      hasAccount: Boolean(existing),
      platformName: appConfig.appName,
    });

    return emailService.deliverPlatformEmail({
      to: invite.email,
      subject: `${inviterName} invited you to "${invite.project_name}"`,
      html,
      fromName: invite.tenant_name,
      replyTo: invite.inviter_email || invite.tenant_email || undefined,
      stream: 'PROJECT_INVITES',
    });
  }

  static async notifyExistingInvitee(inviteId: string): Promise<void> {
    const invite = await ProjectInviteModel.findByIdWithContext(inviteId);
    if (!invite || invite.status !== 'PENDING') return;
    const user = invite.invited_user_id ? await UserModel.findById(invite.invited_user_id) : await UserModel.findByEmail(invite.email);
    if (!user) return;
    const token = invite.token_enc ? decryptSecret(invite.token_enc) : null;
    const inviterName = fullName(invite.inviter_first_name, invite.inviter_last_name, invite.tenant_name);
    await UserNotificationService.notifyUser(user.id, {
      tenantId: invite.tenant_id,
      type: 'PROJECT_INVITE',
      title: `Invitation: ${invite.project_name}`,
      body: `${inviterName} (${invite.tenant_name}) invited you to join as ${
        invite.access_role === 'CLIENT' ? 'a client' : invite.role_in_project || 'a team member'
      }.`,
      url: token ? `/invite/${encodeURIComponent(token)}` : '/workspace',
      entityType: 'project_invite',
      entityId: invite.id,
      dedupeKey: `project-invite:${invite.id}:${invite.send_count || 0}`,
    });
  }

  // ──────────────────────────────────────────────
  // Accepting / declining
  // ──────────────────────────────────────────────

  static async getInviteByToken(token: string): Promise<{ state: InviteState; invite: any | null; hasAccount: boolean }> {
    if (!token || token.length < 20 || token.length > 200) return { state: 'NOT_FOUND', invite: null, hasAccount: false };
    const invite = await ProjectInviteModel.findByTokenHash(hashToken(token));
    const state = describeInviteState(invite);
    const hasAccount = invite ? Boolean(await UserModel.findByEmail(invite.email)) : false;
    return { state, invite, hasAccount };
  }

  /** Accept on behalf of the signed-in user; the account email must match the invitation. */
  static async acceptInvite(params: { user: any; token: string }): Promise<{
    status: 'OK' | 'INVALID' | 'EMAIL_MISMATCH';
    error?: string;
    projectId?: string;
    redirectTo?: string;
    projectName?: string;
  }> {
    const { state, invite } = await this.getInviteByToken(params.token);
    if (state !== 'VALID' || !invite) {
      return { status: 'INVALID', error: 'This invitation is no longer valid. Ask the project owner to send a new one.' };
    }
    return this.acceptLoadedInvite(params.user, invite);
  }

  /** Accept or decline a pending invitation from the signed-in user's workspace inbox. */
  static async acceptInviteById(params: { user: any; inviteId: string; decision: unknown }): Promise<{
    status: 'OK' | 'INVALID';
    message: string;
    redirectTo?: string;
    declined?: boolean;
  }> {
    const invite = await ProjectInviteModel.findByIdWithContext(params.inviteId);
    const valid =
      invite &&
      invite.status === 'PENDING' &&
      new Date(invite.expires_at).getTime() > Date.now() &&
      String(invite.email).toLowerCase() === String(params.user?.email || '').toLowerCase();
    if (!valid) return { status: 'INVALID', message: 'That invitation is no longer available.' };

    if (String(params.decision || '').toLowerCase() === 'decline') {
      const declined = await ProjectInviteModel.markDeclined(invite.id, params.user.id);
      if (!declined) return { status: 'INVALID', message: 'That invitation is no longer available.' };
      await this.log({
        project: { id: invite.project_id, tenant_id: invite.tenant_id },
        actor: params.user,
        eventType: 'INVITE_DECLINED',
        subjectEmail: invite.email,
        subjectUserId: params.user.id,
        description: `${invite.email} declined the invitation`,
        metadata: { inviteId: invite.id },
      });
      return { status: 'OK', declined: true, message: `You declined the invitation to ${invite.project_name}.`, redirectTo: '/workspace' };
    }

    const res = await this.acceptLoadedInvite(params.user, invite);
    if (res.status !== 'OK') return { status: 'INVALID', message: res.error || 'Could not accept the invitation.' };
    return { status: 'OK', message: `Welcome to ${res.projectName}!`, redirectTo: res.redirectTo };
  }

  private static async acceptLoadedInvite(user: any, invite: any): Promise<{
    status: 'OK' | 'INVALID' | 'EMAIL_MISMATCH';
    error?: string;
    projectId?: string;
    redirectTo?: string;
    projectName?: string;
  }> {
    if (String(user?.email || '').toLowerCase() !== String(invite.email).toLowerCase()) {
      return {
        status: 'EMAIL_MISMATCH',
        error: `This invitation was sent to ${invite.email}. Sign in with that account to accept it.`,
      };
    }

    const accepted = await ProjectInviteModel.markAccepted(invite.id, user.id);
    if (!accepted) {
      return { status: 'INVALID', error: 'This invitation is no longer valid. Ask the project owner to send a new one.' };
    }

    const accessRole: ProjectAccessRole = invite.access_role === 'CLIENT' ? 'CLIENT' : 'MEMBER';
    await ProjectParticipantModel.upsertParticipant({
      projectId: invite.project_id,
      userId: user.id,
      roleInProject: invite.role_in_project || (accessRole === 'CLIENT' ? 'Client' : 'Contributor'),
      accessRole,
      addedById: invite.invited_by_id || null,
      inviteId: invite.id,
    });

    const project = { id: invite.project_id, tenant_id: invite.tenant_id };
    const name = fullName(user.firstName, user.lastName, user.email);
    await this.log({
      project,
      actor: user,
      eventType: 'INVITE_ACCEPTED',
      subjectEmail: invite.email,
      subjectUserId: user.id,
      description: `${name} accepted the invitation and joined as ${accessRole === 'CLIENT' ? 'a client' : invite.role_in_project || 'a team member'}`,
      metadata: { inviteId: invite.id, accessRole },
    });

    if (invite.invited_by_id && invite.invited_by_id !== user.id) {
      await UserNotificationService.notifyUser(invite.invited_by_id, {
        tenantId: invite.tenant_id,
        type: 'PROJECT_INVITE',
        title: `${name} joined ${invite.project_name}`,
        body: `${invite.email} accepted your invitation${accessRole === 'CLIENT' ? ' as a client' : ''}.`,
        url: `/projects/${invite.project_id}#access`,
        entityType: 'project_invite',
        entityId: invite.id,
        dedupeKey: `project-invite-accepted:${invite.id}`,
      });
    }

    const access = await this.resolveWorkspaceAccess(user, invite.project_id);
    return {
      status: 'OK',
      projectId: invite.project_id,
      projectName: invite.project_name,
      redirectTo: access.kind === 'STAFF' ? `/projects/${invite.project_id}` : `/workspace/projects/${invite.project_id}`,
    };
  }

  static async declineInvite(params: { user: any | null; token: string }) {
    const { state, invite } = await this.getInviteByToken(params.token);
    if (state !== 'VALID' || !invite) return { status: 'INVALID' as const };
    if (params.user && String(params.user.email).toLowerCase() !== String(invite.email).toLowerCase()) {
      return { status: 'EMAIL_MISMATCH' as const };
    }
    const declined = await ProjectInviteModel.markDeclined(invite.id, params.user?.id || null);
    if (!declined) return { status: 'INVALID' as const };
    await this.log({
      project: { id: invite.project_id, tenant_id: invite.tenant_id },
      actor: params.user,
      eventType: 'INVITE_DECLINED',
      subjectEmail: invite.email,
      subjectUserId: params.user?.id || invite.invited_user_id || null,
      description: `${invite.email} declined the invitation`,
      metadata: { inviteId: invite.id },
    });
    return { status: 'OK' as const, projectName: invite.project_name };
  }

  /**
   * Create an account for an invitee who has none. The account belongs to no tenant:
   * it reaches projects only through the invitations it accepts.
   */
  static async registerInvitee(params: { token: string; body: any }): Promise<{
    status: 'OK' | 'INVALID' | 'ACCOUNT_EXISTS' | 'VALIDATION_ERROR';
    error?: string;
    user?: any;
  }> {
    const { state, invite } = await this.getInviteByToken(params.token);
    if (state !== 'VALID' || !invite) {
      return { status: 'INVALID', error: 'This invitation is no longer valid. Ask the project owner to send a new one.' };
    }
    if (await UserModel.findByEmail(invite.email)) {
      return { status: 'ACCOUNT_EXISTS', error: 'An account with this email already exists. Sign in to accept the invitation.' };
    }

    const firstName = cleanText(params.body?.firstName, 80);
    const lastName = cleanText(params.body?.lastName, 80);
    const password = typeof params.body?.password === 'string' ? params.body.password : '';
    const confirm = typeof params.body?.confirmPassword === 'string' ? params.body.confirmPassword : '';
    if (!firstName || !lastName) return { status: 'VALIDATION_ERROR', error: 'Please enter your first and last name.' };
    if (password.length < 8) return { status: 'VALIDATION_ERROR', error: 'Password must be at least 8 characters.' };
    if (password !== confirm) return { status: 'VALIDATION_ERROR', error: 'Passwords do not match.' };

    try {
      const user = await UserModel.create({
        tenantId: null,
        email: invite.email,
        passwordHash: await bcrypt.hash(password, 12),
        firstName,
        lastName,
        role: invite.access_role === 'CLIENT' ? UserRole.CLIENT_PORTAL : UserRole.TEAM_MEMBER,
        projectScope: 'ASSIGNED',
      });
      await ProjectInviteModel.linkPendingToUser(invite.email, user.id);
      return { status: 'OK', user };
    } catch (err: any) {
      if (err?.code === '23505') {
        return { status: 'ACCOUNT_EXISTS', error: 'An account with this email already exists. Sign in to accept the invitation.' };
      }
      throw err;
    }
  }

  // ──────────────────────────────────────────────
  // Staff-side panels on /projects/:id
  // ──────────────────────────────────────────────

  static async getManagementPanels(params: { user: any; project: any }) {
    const canManage = await this.canManageAccess(params.user, params.project);
    if (!canManage) return null;

    const [participants, invites, activity, feedback] = await Promise.all([
      ProjectParticipantModel.listParticipants(params.project.id),
      ProjectInviteModel.listForProject(params.project.id),
      ProjectActivityModel.listForProject(params.project.id),
      ProjectFeedbackModel.listForProject(params.project.id),
    ]);

    const inviteRows = invites.map((inv: any) => {
      const token = inv.status === 'PENDING' && !inv.is_expired && inv.token_enc ? decryptSecret(inv.token_enc) : null;
      return {
        ...inv,
        display_status: inv.is_expired ? 'EXPIRED' : inv.status,
        link: token ? buildInviteUrl(token) : null,
        inviter_name: fullName(inv.inviter_first_name, inv.inviter_last_name),
        accepter_name: fullName(inv.accepter_first_name, inv.accepter_last_name),
        revoker_name: fullName(inv.revoker_first_name, inv.revoker_last_name),
      };
    });

    return {
      canManageAccess: true,
      participants,
      invites: inviteRows,
      activity: activity.map((a: any) => ({ ...a, label: ACTIVITY_LABELS[a.event_type] || a.event_type })),
      feedback,
      unreadFeedbackCount: feedback.filter((f: any) => !f.read_at).length,
      clientInviteEmail: params.project.client_email || '',
    };
  }

  static async markFeedbackRead(projectId: string): Promise<void> {
    await ProjectFeedbackModel.markAllRead(projectId);
  }

  static async respondToProposal(params: {
    user: any;
    tenantId?: string;
    projectId: string;
    feedbackId: string;
    decision: unknown;
    response: unknown;
  }) {
    const gate = await this.requireManager(params);
    if (!gate.ok) return { status: 'FORBIDDEN' as const, error: gate.error };

    const decision = String(params.decision || '').toUpperCase();
    if (decision !== 'ACCEPTED' && decision !== 'DECLINED') {
      return { status: 'VALIDATION_ERROR' as const, error: 'Choose whether to accept or decline the proposal.' };
    }
    const response = cleanText(params.response, MAX_NOTE_LENGTH) || null;
    const updated = await ProjectFeedbackModel.respondToProposal(params.feedbackId, gate.project.id, {
      status: decision,
      response,
      respondedById: params.user.id,
    });
    if (!updated) return { status: 'NOT_FOUND' as const, error: 'Change proposal not found.' };

    await this.log({
      project: gate.project,
      actor: params.user,
      eventType: decision === 'ACCEPTED' ? 'PROPOSAL_ACCEPTED' : 'PROPOSAL_DECLINED',
      subjectUserId: updated.author_id,
      description: `${decision === 'ACCEPTED' ? 'Accepted' : 'Declined'} the change proposal "${updated.title || 'Untitled'}"`,
      metadata: { feedbackId: updated.id },
    });

    if (updated.author_id) {
      await UserNotificationService.notifyUser(updated.author_id, {
        tenantId: gate.project.tenant_id,
        type: 'PROJECT_PROGRESS',
        title: `Your proposal was ${decision === 'ACCEPTED' ? 'accepted' : 'declined'}`,
        body: `${updated.title || 'Change proposal'} on ${gate.project.name}${response ? `: ${response.slice(0, 140)}` : ''}`,
        url: `/workspace/projects/${gate.project.id}#feedback`,
        entityType: 'project_feedback',
        entityId: updated.id,
        dedupeKey: `proposal-response:${updated.id}:${decision}`,
      });
    }
    return { status: 'OK' as const, decision };
  }

  /** After a project is created: invite the team emails and, optionally, the client contact. */
  static async inviteOnProjectCreate(params: { user: any; project: any; body: any }) {
    const summary = { invited: 0, skipped: [] as Array<{ email: string; reason: string }> };
    const body = params.body || {};
    const project = { ...params.project, tenant_id: params.project.tenantId || params.project.tenant_id };

    if (String(body.teamInviteEmails || '').trim()) {
      const res = await this.createInvites({
        user: params.user,
        projectId: project.id,
        emails: body.teamInviteEmails,
        accessRole: 'MEMBER',
        roleInProject: body.teamInviteRole,
        preauthorizedProject: project,
      });
      summary.invited += res.created.length;
      summary.skipped.push(...res.skipped);
    }

    const wantsClient = body.inviteClient === 'on' || body.inviteClient === 'true' || body.inviteClient === true;
    if (wantsClient) {
      let clientEmail = cleanText(body.clientInviteEmail, 255);
      if (!clientEmail && project.clientId) {
        const client = await ClientModel.findById(project.clientId, project.tenant_id);
        clientEmail = client?.email || '';
      }
      if (clientEmail) {
        const res = await this.createInvites({
          user: params.user,
          projectId: project.id,
          emails: clientEmail,
          accessRole: 'CLIENT',
          preauthorizedProject: project,
        });
        summary.invited += res.created.length;
        summary.skipped.push(...res.skipped);
      } else {
        summary.skipped.push({ email: '(client)', reason: 'the client has no email address on record' });
      }
    }
    return summary;
  }

  // ──────────────────────────────────────────────
  // Workspace (members from other tenants & clients)
  // ──────────────────────────────────────────────

  static async getWorkspaceHome(user: any) {
    const [projects, pendingInvites] = await Promise.all([
      ProjectParticipantModel.listSharedProjectsForUser(user.id),
      ProjectInviteModel.listPendingForEmail(user.email),
    ]);
    return { projects, pendingInvites };
  }

  static async getWorkspaceData(params: { user: any; projectId: string }) {
    const access = await this.resolveWorkspaceAccess(params.user, params.projectId);
    if (access.kind === 'NONE') return { status: 'NOT_FOUND' as const };
    if (access.kind === 'STAFF') return { status: 'STAFF' as const };

    const project = access.project;
    const isClient = access.kind === 'CLIENT';
    const [tasks, documents, participants, invoices, feedback] = await Promise.all([
      ProjectWorkspaceModel.listTasks(project.id),
      ProjectWorkspaceModel.listDocuments(project.id),
      ProjectParticipantModel.listParticipants(project.id),
      isClient ? ProjectWorkspaceModel.listClientInvoices(project.id) : Promise.resolve([]),
      isClient ? ProjectFeedbackModel.listForProject(project.id, params.user.id) : Promise.resolve([]),
    ]);

    ProjectParticipantModel.touchActivity(project.id, params.user.id).catch(() => undefined);

    // Clients and outside collaborators see names and roles, never contact details.
    const team = participants
      .filter((p: any) => p.is_active !== false)
      .map((p: any) => ({
        name: fullName(p.first_name, p.last_name, 'Participant'),
        role: p.access_role === 'CLIENT' ? 'Client' : p.role_in_project || 'Contributor',
        isClient: p.access_role === 'CLIENT',
        isYou: p.user_id === params.user.id,
      }));

    const notesByTask: Record<string, any[]> = {};
    feedback.forEach((f: any) => {
      if (f.task_id) (notesByTask[f.task_id] = notesByTask[f.task_id] || []).push(f);
    });

    return {
      status: 'OK' as const,
      accessKind: access.kind,
      project,
      membership: access.membership,
      tasks,
      documents,
      team,
      invoices,
      feedback,
      notesByTask,
      canPostFeedback: isClient,
      canUpdateOwnTasks: access.kind === 'MEMBER',
    };
  }

  /** Client note (project-level or on a milestone) or a change proposal. */
  static async submitFeedback(params: {
    user: any;
    projectId: string;
    kind: 'NOTE' | 'CHANGE_REQUEST';
    body: any;
  }): Promise<{ status: 'OK' | 'FORBIDDEN' | 'VALIDATION_ERROR' | 'NOT_FOUND'; error?: string }> {
    const access = await this.resolveWorkspaceAccess(params.user, params.projectId);
    if (access.kind === 'NONE') return { status: 'NOT_FOUND', error: 'Project not found.' };
    if (access.kind !== 'CLIENT') {
      return { status: 'FORBIDDEN', error: 'Only the project client can post notes and change proposals here.' };
    }

    const text = cleanText(params.body?.body, MAX_NOTE_LENGTH);
    const title = params.kind === 'CHANGE_REQUEST' ? cleanText(params.body?.title, MAX_TITLE_LENGTH) : '';
    if (!text) return { status: 'VALIDATION_ERROR', error: 'Please write something before submitting.' };
    if (params.kind === 'CHANGE_REQUEST' && !title) {
      return { status: 'VALIDATION_ERROR', error: 'Give your proposal a short title.' };
    }

    const rawTask = typeof params.body?.taskId === 'string' ? params.body.taskId.trim() : '';
    let task: any = null;
    if (rawTask) {
      task = await ProjectWorkspaceModel.findTask(rawTask, access.project.id);
      if (!task) return { status: 'VALIDATION_ERROR', error: 'That milestone does not belong to this project.' };
    }

    const feedback = await ProjectFeedbackModel.create({
      tenantId: access.project.tenant_id,
      projectId: access.project.id,
      taskId: task?.id || null,
      authorId: params.user.id,
      kind: params.kind,
      title: title || null,
      body: text,
    });

    const eventType = params.kind === 'CHANGE_REQUEST' ? 'CHANGE_PROPOSED' : task ? 'CLIENT_MILESTONE_NOTE' : 'CLIENT_NOTE';
    const name = actorName(params.user);
    await this.log({
      project: access.project,
      actor: params.user,
      eventType,
      subjectUserId: params.user.id,
      description:
        params.kind === 'CHANGE_REQUEST'
          ? `${name} proposed a change: "${title}"`
          : task
            ? `${name} left a note on milestone "${task.title}"`
            : `${name} left a project note`,
      metadata: { feedbackId: feedback.id, taskId: task?.id || null },
    });
    JobQueue.dispatch('notify.clientFeedback', { projectId: access.project.id, feedbackId: feedback.id });
    return { status: 'OK' };
  }

  /** Outside collaborators may move the status of milestones assigned to them. */
  static async updateOwnTaskStatus(params: { user: any; projectId: string; taskId: string; status: unknown }) {
    const access = await this.resolveWorkspaceAccess(params.user, params.projectId);
    if (access.kind === 'NONE') return { status: 'NOT_FOUND' as const, error: 'Project not found.' };
    if (access.kind !== 'MEMBER') return { status: 'FORBIDDEN' as const, error: 'You cannot change milestones here.' };

    const task = await ProjectWorkspaceModel.findTask(params.taskId, access.project.id);
    if (!task) return { status: 'NOT_FOUND' as const, error: 'Milestone not found.' };
    if (task.assigned_to_id !== params.user.id) {
      return { status: 'FORBIDDEN' as const, error: 'You can only update milestones assigned to you.' };
    }
    const next = String(params.status || '').trim();
    if (!(Object.values(TaskStatus) as string[]).includes(next)) {
      return { status: 'VALIDATION_ERROR' as const, error: 'Choose a valid status.' };
    }

    const updated = await TaskModel.updateStatus(task.id, access.project.id, access.project.tenant_id, next as TaskStatus);
    if (!updated) return { status: 'NOT_FOUND' as const, error: 'Milestone not found.' };

    if (task.status !== next) {
      await this.log({
        project: access.project,
        actor: params.user,
        eventType: 'MILESTONE_STATUS',
        subjectUserId: params.user.id,
        description: `${actorName(params.user)} moved "${task.title}" to ${next.replace(/_/g, ' ').toLowerCase()}`,
        metadata: { taskId: task.id, from: task.status, to: next },
      });
      JobQueue.dispatch('notify.projectProgress', {
        projectId: access.project.id,
        taskId: task.id,
        fromStatus: task.status,
        toStatus: next,
        actorId: params.user.id,
      });
    }
    return { status: 'OK' as const };
  }

  static async buildWorkspaceDocumentDownload(params: { user: any; projectId: string; docId: string }) {
    const access = await this.resolveWorkspaceAccess(params.user, params.projectId);
    if (access.kind !== 'CLIENT' && access.kind !== 'MEMBER') {
      return { ok: false as const, error: 'Document not found.' };
    }
    const doc = await ProjectModel.findDocumentById(params.docId, access.project.id, access.project.tenant_id);
    if (!doc) return { ok: false as const, error: 'Document not found.' };
    const fileData = await storageService.getFileBuffer(doc.file_url);
    if (!fileData) return { ok: false as const, error: 'File contents could not be retrieved.' };

    const classification = classifyFile(doc.name, doc.file_type, doc.file_url);
    const effectiveName = ProjectService.resolveEffectiveFilename(doc, classification.extension);
    return {
      ok: true as const,
      contentDisposition: buildContentDisposition('attachment', effectiveName),
      buffer: fileData.buffer,
    };
  }
}

export default ProjectCollaborationService;
