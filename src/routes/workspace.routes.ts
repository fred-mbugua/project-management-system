// ══════════════════════════════════════════════════════════════════════
// Project Invitation & Shared Workspace Routes
//  - inviteRouter (/invite): public; works signed in or out
//  - workspaceRouter (/workspace): signed in, no organization required
// ══════════════════════════════════════════════════════════════════════

import { Router } from 'express';
import workspaceController from '../controllers/ProjectWorkspaceController';
import { requireAuth, optionalAuth } from '../middleware/auth';
import { rateLimit } from '../middleware/rateLimit';

const inviteSignupLimiter = rateLimit({
  name: 'invite-signup-ip',
  windowSeconds: 60 * 60,
  max: 10,
  redirectTo: (req) => `/invite/${encodeURIComponent(String(req.params.token || ''))}`,
  message: 'Too many sign-up attempts from your network. Please try again later.',
});

export const inviteRouter = Router();
inviteRouter.get('/:token', optionalAuth, workspaceController.showInvite);
inviteRouter.post('/:token/accept', requireAuth, workspaceController.acceptInvite);
inviteRouter.post('/:token/decline', optionalAuth, workspaceController.declineInvite);
inviteRouter.post('/:token/register', inviteSignupLimiter, workspaceController.registerFromInvite);

export const workspaceRouter = Router();
workspaceRouter.use(requireAuth);
workspaceRouter.get('/', workspaceController.home);
workspaceRouter.post('/invites/:inviteId/respond', workspaceController.openPendingInvite);
workspaceRouter.get('/projects/:id', workspaceController.showProject);
workspaceRouter.post('/projects/:id/notes', workspaceController.postNote);
workspaceRouter.post('/projects/:id/proposals', workspaceController.postProposal);
workspaceRouter.post('/projects/:id/tasks/:taskId/status', workspaceController.updateTaskStatus);
workspaceRouter.get('/projects/:id/documents/:docId/download', workspaceController.downloadDocument);
