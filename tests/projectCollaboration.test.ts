// Project collaboration: invite rules, workspace access, client restrictions.
// The model layer is mocked so these run without a database.

jest.mock('../src/models', () => ({
  UserModel: { findByEmail: jest.fn(), findById: jest.fn(), create: jest.fn() },
  ProjectModel: { isUserAssignedToProject: jest.fn(), findDocumentById: jest.fn() },
  ClientModel: { findById: jest.fn() },
  TaskModel: { updateStatus: jest.fn() },
  UserRole: {
    SUPER_ADMIN: 'SUPER_ADMIN',
    TENANT_OWNER: 'TENANT_OWNER',
    PROJECT_MANAGER: 'PROJECT_MANAGER',
    ACCOUNTANT: 'ACCOUNTANT',
    TEAM_MEMBER: 'TEAM_MEMBER',
    CLIENT_PORTAL: 'CLIENT_PORTAL',
  },
  TaskStatus: { TODO: 'TODO', IN_PROGRESS: 'IN_PROGRESS', IN_REVIEW: 'IN_REVIEW', COMPLETED: 'COMPLETED', BLOCKED: 'BLOCKED' },
}));
jest.mock('../src/models/projectCollaboration.model', () => ({
  ProjectInviteModel: {
    create: jest.fn(),
    findPendingByEmail: jest.fn(),
    findByTokenHash: jest.fn(),
    recordSend: jest.fn(),
    markAccepted: jest.fn(),
  },
  ProjectParticipantModel: { findMembership: jest.fn(), upsertParticipant: jest.fn() },
  ProjectActivityModel: { log: jest.fn() },
  ProjectFeedbackModel: { create: jest.fn() },
  ProjectWorkspaceModel: { findProjectWithTenant: jest.fn(), findTask: jest.fn() },
}));
jest.mock('../src/services/project.service', () => ({
  ProjectService: { verifyProjectAccess: jest.fn(), resolveEffectiveFilename: jest.fn() },
}));
jest.mock('../src/services/email.service', () => ({ emailService: {} }));
jest.mock('../src/services/userNotification.service', () => ({ UserNotificationService: { notifyUser: jest.fn() } }));
jest.mock('../src/services/storage.service', () => ({ __esModule: true, default: {} }));
jest.mock('../src/queue/jobQueue', () => ({ JobQueue: { dispatch: jest.fn() } }));

import { ProjectCollaborationService, parseEmailList } from '../src/services/projectCollaboration.service';
import { UserModel, TaskModel } from '../src/models';
import {
  ProjectInviteModel,
  ProjectParticipantModel,
  ProjectFeedbackModel,
  ProjectWorkspaceModel,
} from '../src/models/projectCollaboration.model';
import { ProjectService } from '../src/services/project.service';
import { JobQueue } from '../src/queue/jobQueue';

const m = <T>(fn: T) => fn as unknown as jest.Mock;

const project = { id: 'p1', tenant_id: 'tA', name: 'Site', tenant_is_active: true };
const owner = { id: 'owner', tenantId: 'tA', role: 'TENANT_OWNER', email: 'owner@a.com', firstName: 'O', lastName: 'W' };

beforeEach(() => {
  jest.clearAllMocks();
  m(ProjectWorkspaceModel.findProjectWithTenant).mockResolvedValue(project);
  m(ProjectService.verifyProjectAccess).mockResolvedValue({ project, denied: false });
});

describe('parseEmailList', () => {
  test('splits on commas, spaces and newlines, lowercases, de-duplicates, flags invalid', () => {
    const r = parseEmailList('A@x.com, b@y.org\nA@X.com; not-an-email');
    expect(r.valid).toEqual(['a@x.com', 'b@y.org']);
    expect(r.invalid).toEqual(['not-an-email']);
  });
});

describe('resolveWorkspaceAccess', () => {
  test('a member from another tenant gets MEMBER access', async () => {
    m(ProjectParticipantModel.findMembership).mockResolvedValue({ access_role: 'MEMBER' });
    const a = await ProjectCollaborationService.resolveWorkspaceAccess({ id: 'x', tenantId: 'tB', role: 'TENANT_OWNER' }, 'p1');
    expect(a.kind).toBe('MEMBER');
  });

  test('a client membership is CLIENT, even for a user of another tenant', async () => {
    m(ProjectParticipantModel.findMembership).mockResolvedValue({ access_role: 'CLIENT' });
    const a = await ProjectCollaborationService.resolveWorkspaceAccess({ id: 'c', tenantId: null, role: 'CLIENT_PORTAL' }, 'p1');
    expect(a.kind).toBe('CLIENT');
  });

  test('staff of the owning tenant are STAFF; outsiders without membership get nothing', async () => {
    m(ProjectParticipantModel.findMembership).mockResolvedValue(null);
    expect((await ProjectCollaborationService.resolveWorkspaceAccess(owner, 'p1')).kind).toBe('STAFF');
    expect((await ProjectCollaborationService.resolveWorkspaceAccess({ id: 'z', tenantId: 'tB', role: 'TENANT_OWNER' }, 'p1')).kind).toBe('NONE');
  });

  test('no access when the owning tenant is suspended', async () => {
    m(ProjectWorkspaceModel.findProjectWithTenant).mockResolvedValue({ ...project, tenant_is_active: false });
    m(ProjectParticipantModel.findMembership).mockResolvedValue({ access_role: 'CLIENT' });
    const a = await ProjectCollaborationService.resolveWorkspaceAccess({ id: 'c', tenantId: null, role: 'CLIENT_PORTAL' }, 'p1');
    expect(a.kind).toBe('NONE');
  });
});

describe('createInvites', () => {
  beforeEach(() => {
    m(ProjectInviteModel.findPendingByEmail).mockResolvedValue(null);
    m(ProjectInviteModel.create).mockImplementation(async (d: any) => ({ id: `inv-${d.email}`, expires_at: d.expiresAt }));
    m(ProjectParticipantModel.findMembership).mockResolvedValue(null);
  });

  test('invites new and existing users; existing users also get an in-app notification', async () => {
    m(UserModel.findByEmail).mockImplementation(async (e: string) =>
      e === 'known@b.com' ? { id: 'known', isActive: true, role: 'TEAM_MEMBER', tenantId: 'tB' } : null
    );
    const r = await ProjectCollaborationService.createInvites({
      user: owner, tenantId: 'tA', projectId: 'p1', emails: 'new@c.com, known@b.com', accessRole: 'MEMBER',
    });
    expect(r.status).toBe('OK');
    expect(r.created.map((c) => c.email)).toEqual(['new@c.com', 'known@b.com']);
    expect(r.created[0].link).toMatch(/\/invite\/[A-Za-z0-9_-]{40,}$/);
    const jobs = m(JobQueue.dispatch).mock.calls.map((c: any[]) => c[0]);
    expect(jobs.filter((j: string) => j === 'email.projectInvite')).toHaveLength(2);
    expect(jobs.filter((j: string) => j === 'notify.projectInvite')).toHaveLength(1);
    // The link token is stored hashed, never in plain text.
    const stored = m(ProjectInviteModel.create).mock.calls[0][0];
    expect(stored.tokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(r.created[0].link).not.toContain(stored.tokenHash);
  });

  test('skips existing members, pending invites, yourself, and own staff invited as client', async () => {
    m(UserModel.findByEmail).mockImplementation(async (e: string) => {
      if (e === 'member@b.com') return { id: 'mem', isActive: true, role: 'TEAM_MEMBER', tenantId: 'tB' };
      if (e === 'staff@a.com') return { id: 'stf', isActive: true, role: 'ACCOUNTANT', tenantId: 'tA' };
      return null;
    });
    m(ProjectParticipantModel.findMembership).mockImplementation(async (_p: string, u: string) => (u === 'mem' ? { access_role: 'MEMBER' } : null));
    m(ProjectInviteModel.findPendingByEmail).mockImplementation(async (_p: string, e: string) => (e === 'pending@c.com' ? { id: 'x' } : null));

    const r = await ProjectCollaborationService.createInvites({
      user: owner, tenantId: 'tA', projectId: 'p1', accessRole: 'CLIENT',
      emails: 'member@b.com pending@c.com owner@a.com staff@a.com',
    });
    expect(r.created).toHaveLength(0);
    expect(r.skipped.map((s) => s.email)).toEqual(['member@b.com', 'pending@c.com', 'owner@a.com', 'staff@a.com']);
  });

  test('only managers can invite', async () => {
    const r = await ProjectCollaborationService.createInvites({
      user: { id: 't', tenantId: 'tA', role: 'TEAM_MEMBER', permissions: { projects: 'view' } },
      tenantId: 'tA', projectId: 'p1', emails: 'a@b.com', accessRole: 'MEMBER',
    });
    expect(r.status).toBe('FORBIDDEN');
    expect(ProjectInviteModel.create).not.toHaveBeenCalled();
  });
});

describe('acceptInvite', () => {
  const invite = {
    id: 'inv', email: 'guest@c.com', status: 'PENDING', expires_at: new Date(Date.now() + 86400000),
    tenant_is_active: true, project_id: 'p1', tenant_id: 'tA', access_role: 'CLIENT', project_name: 'Site', invited_by_id: 'owner',
  };

  test('rejects a signed-in account whose email differs from the invitation', async () => {
    m(ProjectInviteModel.findByTokenHash).mockResolvedValue(invite);
    m(UserModel.findByEmail).mockResolvedValue({ id: 'g' });
    const r = await ProjectCollaborationService.acceptInvite({ user: { id: 'other', email: 'other@c.com' }, token: 'x'.repeat(43) });
    expect(r.status).toBe('EMAIL_MISMATCH');
    expect(ProjectParticipantModel.upsertParticipant).not.toHaveBeenCalled();
  });

  test('joins the project with the invited access role and sends a client to the workspace', async () => {
    m(ProjectInviteModel.findByTokenHash).mockResolvedValue(invite);
    m(UserModel.findByEmail).mockResolvedValue({ id: 'g' });
    m(ProjectInviteModel.markAccepted).mockResolvedValue({ ...invite, status: 'ACCEPTED' });
    m(ProjectParticipantModel.findMembership).mockResolvedValue({ access_role: 'CLIENT' });
    const r = await ProjectCollaborationService.acceptInvite({
      user: { id: 'g', email: 'Guest@c.com', tenantId: null, role: 'CLIENT_PORTAL' }, token: 'x'.repeat(43),
    });
    expect(r.status).toBe('OK');
    expect(r.redirectTo).toBe('/workspace/projects/p1');
    expect(m(ProjectParticipantModel.upsertParticipant).mock.calls[0][0]).toMatchObject({ userId: 'g', accessRole: 'CLIENT' });
  });

  test('a revoked invitation cannot be accepted', async () => {
    m(ProjectInviteModel.findByTokenHash).mockResolvedValue({ ...invite, status: 'REVOKED' });
    const r = await ProjectCollaborationService.acceptInvite({ user: { id: 'g', email: 'guest@c.com' }, token: 'x'.repeat(43) });
    expect(r.status).toBe('INVALID');
  });
});

describe('client and collaborator permissions in the workspace', () => {
  test('only clients may post notes and proposals', async () => {
    m(ProjectParticipantModel.findMembership).mockResolvedValue({ access_role: 'MEMBER' });
    const r = await ProjectCollaborationService.submitFeedback({
      user: { id: 'm', tenantId: 'tB', role: 'TEAM_MEMBER' }, projectId: 'p1', kind: 'NOTE', body: { body: 'hello' },
    });
    expect(r.status).toBe('FORBIDDEN');
    expect(ProjectFeedbackModel.create).not.toHaveBeenCalled();
  });

  test('a client milestone note is stored against the milestone and alerts the team', async () => {
    m(ProjectParticipantModel.findMembership).mockResolvedValue({ access_role: 'CLIENT' });
    m(ProjectWorkspaceModel.findTask).mockResolvedValue({ id: 't1', title: 'Design' });
    m(ProjectFeedbackModel.create).mockResolvedValue({ id: 'f1' });
    const r = await ProjectCollaborationService.submitFeedback({
      user: { id: 'c', tenantId: null, role: 'CLIENT_PORTAL' }, projectId: 'p1', kind: 'NOTE', body: { body: 'Looks good', taskId: 't1' },
    });
    expect(r.status).toBe('OK');
    expect(m(ProjectFeedbackModel.create).mock.calls[0][0]).toMatchObject({ taskId: 't1', kind: 'NOTE' });
    expect(JobQueue.dispatch).toHaveBeenCalledWith('notify.clientFeedback', { projectId: 'p1', feedbackId: 'f1' });
  });

  test('clients cannot change milestones; collaborators only their own', async () => {
    m(ProjectParticipantModel.findMembership).mockResolvedValue({ access_role: 'CLIENT' });
    const asClient = await ProjectCollaborationService.updateOwnTaskStatus({
      user: { id: 'c', tenantId: null, role: 'CLIENT_PORTAL' }, projectId: 'p1', taskId: 't1', status: 'COMPLETED',
    });
    expect(asClient.status).toBe('FORBIDDEN');

    m(ProjectParticipantModel.findMembership).mockResolvedValue({ access_role: 'MEMBER' });
    m(ProjectWorkspaceModel.findTask).mockResolvedValue({ id: 't1', assigned_to_id: 'someone-else', status: 'TODO' });
    const notMine = await ProjectCollaborationService.updateOwnTaskStatus({
      user: { id: 'm', tenantId: 'tB', role: 'TEAM_MEMBER' }, projectId: 'p1', taskId: 't1', status: 'COMPLETED',
    });
    expect(notMine.status).toBe('FORBIDDEN');
    expect(TaskModel.updateStatus).not.toHaveBeenCalled();

    m(ProjectWorkspaceModel.findTask).mockResolvedValue({ id: 't1', title: 'Design', assigned_to_id: 'm', status: 'TODO' });
    m(TaskModel.updateStatus).mockResolvedValue({ id: 't1' });
    const mine = await ProjectCollaborationService.updateOwnTaskStatus({
      user: { id: 'm', tenantId: 'tB', role: 'TEAM_MEMBER' }, projectId: 'p1', taskId: 't1', status: 'COMPLETED',
    });
    expect(mine.status).toBe('OK');
    expect(JobQueue.dispatch).toHaveBeenCalledWith('notify.projectProgress', expect.objectContaining({ taskId: 't1', toStatus: 'COMPLETED' }));
  });
});
