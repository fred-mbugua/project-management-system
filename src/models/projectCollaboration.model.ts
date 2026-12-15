// ══════════════════════════════════════════════════════════════════════
// Project Collaboration Model - Raw PostgreSQL Queries
// Invites, cross-tenant participants (members & clients), the per-project
// participation log, and client feedback (notes, milestone notes, proposals).
// ══════════════════════════════════════════════════════════════════════

import { PoolClient } from 'pg';
import { query } from '../config/database';

export type ProjectAccessRole = 'MEMBER' | 'CLIENT';
export type InviteStatus = 'PENDING' | 'ACCEPTED' | 'DECLINED' | 'REVOKED';
export type FeedbackKind = 'NOTE' | 'CHANGE_REQUEST';
export type ProposalStatus = 'OPEN' | 'ACCEPTED' | 'DECLINED';

type Runner = (sql: string, params?: any[]) => Promise<any>;
function runnerFor(client?: PoolClient): Runner {
  return client ? client.query.bind(client) : query;
}

export class ProjectInviteModel {
  static async create(
    data: {
      tenantId: string;
      projectId: string;
      email: string;
      invitedUserId: string | null;
      accessRole: ProjectAccessRole;
      roleInProject: string | null;
      message: string | null;
      tokenHash: string;
      tokenEnc: string | null;
      invitedById: string | null;
      expiresAt: Date;
    },
    client?: PoolClient
  ): Promise<any> {
    const res = await runnerFor(client)(
      `INSERT INTO project_invites (
         tenant_id, project_id, email, invited_user_id, access_role, role_in_project, message,
         token_hash, token_enc, invited_by_id, expires_at, send_count, last_sent_at
       ) VALUES ($1, $2, LOWER($3), $4, $5, $6, $7, $8, $9, $10, $11, 0, NULL)
       RETURNING *`,
      [
        data.tenantId,
        data.projectId,
        data.email.trim(),
        data.invitedUserId,
        data.accessRole,
        data.roleInProject,
        data.message,
        data.tokenHash,
        data.tokenEnc,
        data.invitedById,
        data.expiresAt,
      ]
    );
    return res.rows[0];
  }

  /** Invite with the project, tenant and inviter details needed by the accept page and the email. */
  static async findByTokenHash(tokenHash: string): Promise<any | null> {
    const res = await query(
      `SELECT pi.*, p.name AS project_name, p.code AS project_code, p.description AS project_description,
              t.name AS tenant_name, t.logo_url AS tenant_logo_url, t.is_active AS tenant_is_active,
              u.first_name AS inviter_first_name, u.last_name AS inviter_last_name
       FROM project_invites pi
       JOIN projects p ON p.id = pi.project_id
       JOIN tenants t ON t.id = pi.tenant_id
       LEFT JOIN users u ON u.id = pi.invited_by_id
       WHERE pi.token_hash = $1
       LIMIT 1`,
      [tokenHash]
    );
    return res.rows[0] || null;
  }

  static async findByIdWithContext(inviteId: string): Promise<any | null> {
    const res = await query(
      `SELECT pi.*, p.name AS project_name, p.code AS project_code,
              t.name AS tenant_name, t.email AS tenant_email,
              u.first_name AS inviter_first_name, u.last_name AS inviter_last_name, u.email AS inviter_email
       FROM project_invites pi
       JOIN projects p ON p.id = pi.project_id
       JOIN tenants t ON t.id = pi.tenant_id
       LEFT JOIN users u ON u.id = pi.invited_by_id
       WHERE pi.id = $1
       LIMIT 1`,
      [inviteId]
    );
    return res.rows[0] || null;
  }

  static async findForProject(inviteId: string, projectId: string): Promise<any | null> {
    const res = await query(`SELECT * FROM project_invites WHERE id = $1 AND project_id = $2 LIMIT 1`, [
      inviteId,
      projectId,
    ]);
    return res.rows[0] || null;
  }

  static async findPendingByEmail(projectId: string, email: string): Promise<any | null> {
    const res = await query(
      `SELECT * FROM project_invites WHERE project_id = $1 AND LOWER(email) = LOWER($2) AND status = 'PENDING' LIMIT 1`,
      [projectId, email.trim()]
    );
    return res.rows[0] || null;
  }

  /** Full invite history for a project, newest first. */
  static async listForProject(projectId: string): Promise<any[]> {
    const res = await query(
      `SELECT pi.*,
              inv.first_name AS inviter_first_name, inv.last_name AS inviter_last_name,
              acc.first_name AS accepter_first_name, acc.last_name AS accepter_last_name,
              rev.first_name AS revoker_first_name, rev.last_name AS revoker_last_name,
              (pi.status = 'PENDING' AND pi.expires_at < NOW()) AS is_expired
       FROM project_invites pi
       LEFT JOIN users inv ON inv.id = pi.invited_by_id
       LEFT JOIN users acc ON acc.id = pi.accepted_by_id
       LEFT JOIN users rev ON rev.id = pi.revoked_by_id
       WHERE pi.project_id = $1
       ORDER BY pi.created_at DESC
       LIMIT 200`,
      [projectId]
    );
    return res.rows;
  }

  /** Live (pending, unexpired) invites addressed to an email, for the invitee's inbox. */
  static async listPendingForEmail(email: string): Promise<any[]> {
    const res = await query(
      `SELECT pi.id, pi.access_role, pi.role_in_project, pi.expires_at, pi.created_at,
              p.name AS project_name, p.code AS project_code, t.name AS tenant_name,
              u.first_name AS inviter_first_name, u.last_name AS inviter_last_name
       FROM project_invites pi
       JOIN projects p ON p.id = pi.project_id
       JOIN tenants t ON t.id = pi.tenant_id
       LEFT JOIN users u ON u.id = pi.invited_by_id
       WHERE LOWER(pi.email) = LOWER($1) AND pi.status = 'PENDING' AND pi.expires_at > NOW()
       ORDER BY pi.created_at DESC`,
      [email.trim()]
    );
    return res.rows;
  }

  static async recordSend(
    inviteId: string,
    data: { expiresAt: Date; tokenHash?: string; tokenEnc?: string | null }
  ): Promise<any | null> {
    const res = await query(
      `UPDATE project_invites SET
         send_count = send_count + 1,
         last_sent_at = NOW(),
         expires_at = $2,
         token_hash = COALESCE($3, token_hash),
         token_enc = CASE WHEN $3::text IS NULL THEN token_enc ELSE $4 END,
         updated_at = NOW()
       WHERE id = $1 AND status = 'PENDING'
       RETURNING *`,
      [inviteId, data.expiresAt, data.tokenHash || null, data.tokenEnc ?? null]
    );
    return res.rows[0] || null;
  }

  /** Atomically move a PENDING invite to ACCEPTED; returns null when it was no longer pending. */
  static async markAccepted(inviteId: string, userId: string, client?: PoolClient): Promise<any | null> {
    const res = await runnerFor(client)(
      `UPDATE project_invites SET status = 'ACCEPTED', accepted_at = NOW(), accepted_by_id = $2,
         invited_user_id = COALESCE(invited_user_id, $2), updated_at = NOW()
       WHERE id = $1 AND status = 'PENDING' AND expires_at > NOW()
       RETURNING *`,
      [inviteId, userId]
    );
    return res.rows[0] || null;
  }

  static async markDeclined(inviteId: string, userId: string | null): Promise<any | null> {
    const res = await query(
      `UPDATE project_invites SET status = 'DECLINED', declined_at = NOW(),
         invited_user_id = COALESCE(invited_user_id, $2), updated_at = NOW()
       WHERE id = $1 AND status = 'PENDING'
       RETURNING *`,
      [inviteId, userId]
    );
    return res.rows[0] || null;
  }

  static async markRevoked(inviteId: string, projectId: string, revokedById: string | null): Promise<any | null> {
    const res = await query(
      `UPDATE project_invites SET status = 'REVOKED', revoked_at = NOW(), revoked_by_id = $3, updated_at = NOW()
       WHERE id = $1 AND project_id = $2 AND status = 'PENDING'
       RETURNING *`,
      [inviteId, projectId, revokedById]
    );
    return res.rows[0] || null;
  }

  /** Link pending invites to a user once they have an account with that email. */
  static async linkPendingToUser(email: string, userId: string): Promise<void> {
    await query(
      `UPDATE project_invites SET invited_user_id = $2, updated_at = NOW()
       WHERE LOWER(email) = LOWER($1) AND status = 'PENDING' AND invited_user_id IS NULL`,
      [email.trim(), userId]
    );
  }
}

export class ProjectParticipantModel {
  static async findMembership(projectId: string, userId: string, client?: PoolClient): Promise<any | null> {
    const res = await runnerFor(client)(
      `SELECT pm.*, u.role AS user_role, u.tenant_id AS user_tenant_id
       FROM project_members pm
       JOIN users u ON u.id = pm.user_id
       WHERE pm.project_id = $1 AND pm.user_id = $2 AND u.is_active = TRUE
       LIMIT 1`,
      [projectId, userId]
    );
    return res.rows[0] || null;
  }

  static async upsertParticipant(
    data: {
      projectId: string;
      userId: string;
      roleInProject: string;
      accessRole: ProjectAccessRole;
      addedById: string | null;
      inviteId: string | null;
    },
    client?: PoolClient
  ): Promise<void> {
    await runnerFor(client)(
      `INSERT INTO project_members (
         id, project_id, user_id, role_in_project, rate_type, rate, joined_at, access_role, added_by_id, invite_id
       ) VALUES (gen_random_uuid()::text, $1, $2, $3, 'hourly', NULL, NOW(), $4, $5, $6)
       ON CONFLICT (project_id, user_id)
       DO UPDATE SET role_in_project = EXCLUDED.role_in_project,
                     access_role = EXCLUDED.access_role,
                     invite_id = EXCLUDED.invite_id`,
      [data.projectId, data.userId, data.roleInProject, data.accessRole, data.addedById, data.inviteId]
    );
  }

  /** Record a visit; throttled so a busy page does not write on every request. */
  static async touchActivity(projectId: string, userId: string): Promise<void> {
    await query(
      `UPDATE project_members SET last_active_at = NOW()
       WHERE project_id = $1 AND user_id = $2
         AND (last_active_at IS NULL OR last_active_at < NOW() - INTERVAL '10 minutes')`,
      [projectId, userId]
    );
  }

  /** Everyone with project access through membership, flagged external when outside the project's tenant. */
  static async listParticipants(projectId: string): Promise<any[]> {
    const res = await query(
      `SELECT pm.user_id, pm.role_in_project, pm.access_role, pm.joined_at, pm.last_active_at,
              u.first_name, u.last_name, u.email, u.role AS user_role, u.is_active,
              ut.name AS user_tenant_name,
              (u.tenant_id IS DISTINCT FROM p.tenant_id) AS is_external,
              ab.first_name AS added_by_first_name, ab.last_name AS added_by_last_name
       FROM project_members pm
       JOIN projects p ON p.id = pm.project_id
       JOIN users u ON u.id = pm.user_id
       LEFT JOIN tenants ut ON ut.id = u.tenant_id
       LEFT JOIN users ab ON ab.id = pm.added_by_id
       WHERE pm.project_id = $1
       ORDER BY CASE WHEN pm.access_role = 'CLIENT' THEN 1 ELSE 0 END, pm.joined_at ASC`,
      [projectId]
    );
    return res.rows;
  }

  /** Projects a user reaches through invitation: another tenant's projects, or any project as a client. */
  static async listSharedProjectsForUser(userId: string): Promise<any[]> {
    const res = await query(
      `SELECT p.id, p.name, p.code, p.status, p.start_date, p.end_date,
              t.name AS tenant_name, t.logo_url AS tenant_logo_url,
              pm.access_role, pm.role_in_project, pm.joined_at,
              (SELECT COUNT(*) FROM tasks tk WHERE tk.project_id = p.id)::int AS task_count,
              (SELECT COUNT(*) FROM tasks tk WHERE tk.project_id = p.id AND tk.status = 'COMPLETED')::int AS completed_count
       FROM project_members pm
       JOIN projects p ON p.id = pm.project_id
       JOIN tenants t ON t.id = p.tenant_id
       JOIN users u ON u.id = pm.user_id
       WHERE pm.user_id = $1 AND t.is_active = TRUE
         AND (u.tenant_id IS DISTINCT FROM p.tenant_id OR pm.access_role = 'CLIENT' OR u.role = 'CLIENT_PORTAL')
       ORDER BY pm.joined_at DESC`,
      [userId]
    );
    return res.rows;
  }

  /** Active users who follow the project as clients. */
  static async findClientUserIds(projectId: string): Promise<string[]> {
    const res = await query(
      `SELECT pm.user_id FROM project_members pm
       JOIN users u ON u.id = pm.user_id
       WHERE pm.project_id = $1 AND u.is_active = TRUE
         AND (pm.access_role = 'CLIENT' OR u.role = 'CLIENT_PORTAL')`,
      [projectId]
    );
    return res.rows.map((r: any) => r.user_id);
  }

  /** External collaborators (other tenants, MEMBER access) who may be assigned this project's tasks. */
  static async findAssignableExternalMembers(projectId: string): Promise<any[]> {
    const res = await query(
      `SELECT u.id, u.first_name, u.last_name, u.email, u.role
       FROM project_members pm
       JOIN projects p ON p.id = pm.project_id
       JOIN users u ON u.id = pm.user_id
       WHERE pm.project_id = $1 AND pm.access_role = 'MEMBER' AND u.is_active = TRUE
         AND u.role <> 'CLIENT_PORTAL'
         AND u.tenant_id IS DISTINCT FROM p.tenant_id
       ORDER BY u.first_name ASC`,
      [projectId]
    );
    return res.rows;
  }

  static async isAssignableExternalMember(projectId: string, userId: string): Promise<boolean> {
    const res = await query(
      `SELECT 1 FROM project_members pm
       JOIN users u ON u.id = pm.user_id
       WHERE pm.project_id = $1 AND pm.user_id = $2 AND pm.access_role = 'MEMBER'
         AND u.is_active = TRUE AND u.role <> 'CLIENT_PORTAL'
       LIMIT 1`,
      [projectId, userId]
    );
    return (res.rowCount || 0) > 0;
  }

  static async removeParticipant(projectId: string, userId: string): Promise<boolean> {
    const res = await query(`DELETE FROM project_members WHERE project_id = $1 AND user_id = $2`, [projectId, userId]);
    return (res.rowCount || 0) > 0;
  }
}

export class ProjectActivityModel {
  static async log(
    data: {
      tenantId: string;
      projectId: string;
      actorId: string | null;
      actorName: string | null;
      eventType: string;
      subjectEmail?: string | null;
      subjectUserId?: string | null;
      description: string;
      metadata?: Record<string, any> | null;
    },
    client?: PoolClient
  ): Promise<void> {
    await runnerFor(client)(
      `INSERT INTO project_activity (
         tenant_id, project_id, actor_id, actor_name, event_type, subject_email, subject_user_id, description, metadata
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        data.tenantId,
        data.projectId,
        data.actorId,
        data.actorName,
        data.eventType,
        data.subjectEmail || null,
        data.subjectUserId || null,
        data.description,
        data.metadata ? JSON.stringify(data.metadata) : null,
      ]
    );
  }

  static async listForProject(projectId: string, limit: number = 200): Promise<any[]> {
    const res = await query(
      `SELECT pa.* FROM project_activity pa
       WHERE pa.project_id = $1
       ORDER BY pa.created_at DESC
       LIMIT $2`,
      [projectId, limit]
    );
    return res.rows;
  }
}

export class ProjectFeedbackModel {
  static async create(data: {
    tenantId: string;
    projectId: string;
    taskId: string | null;
    authorId: string;
    kind: FeedbackKind;
    title: string | null;
    body: string;
  }): Promise<any> {
    const res = await query(
      `INSERT INTO project_client_feedback (tenant_id, project_id, task_id, author_id, kind, title, body, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING *`,
      [
        data.tenantId,
        data.projectId,
        data.taskId,
        data.authorId,
        data.kind,
        data.title,
        data.body,
        data.kind === 'CHANGE_REQUEST' ? 'OPEN' : null,
      ]
    );
    return res.rows[0];
  }

  /** Feedback for a project; pass authorId to limit it to one client's own posts. */
  static async listForProject(projectId: string, authorId: string | null = null): Promise<any[]> {
    const params: any[] = [projectId];
    const authorFilter = authorId ? (params.push(authorId), ' AND f.author_id = $2') : '';
    const res = await query(
      `SELECT f.*, a.first_name AS author_first_name, a.last_name AS author_last_name, a.email AS author_email,
              r.first_name AS responder_first_name, r.last_name AS responder_last_name,
              tk.title AS task_title
       FROM project_client_feedback f
       LEFT JOIN users a ON a.id = f.author_id
       LEFT JOIN users r ON r.id = f.responded_by_id
       LEFT JOIN tasks tk ON tk.id = f.task_id
       WHERE f.project_id = $1${authorFilter}
       ORDER BY f.created_at DESC
       LIMIT 300`,
      params
    );
    return res.rows;
  }

  static async findForProject(feedbackId: string, projectId: string): Promise<any | null> {
    const res = await query(`SELECT * FROM project_client_feedback WHERE id = $1 AND project_id = $2 LIMIT 1`, [
      feedbackId,
      projectId,
    ]);
    return res.rows[0] || null;
  }

  static async respondToProposal(
    feedbackId: string,
    projectId: string,
    data: { status: ProposalStatus; response: string | null; respondedById: string }
  ): Promise<any | null> {
    const res = await query(
      `UPDATE project_client_feedback SET status = $3, response = $4, responded_by_id = $5,
         responded_at = NOW(), read_at = COALESCE(read_at, NOW())
       WHERE id = $1 AND project_id = $2 AND kind = 'CHANGE_REQUEST'
       RETURNING *`,
      [feedbackId, projectId, data.status, data.response, data.respondedById]
    );
    return res.rows[0] || null;
  }

  static async markAllRead(projectId: string): Promise<void> {
    await query(`UPDATE project_client_feedback SET read_at = NOW() WHERE project_id = $1 AND read_at IS NULL`, [
      projectId,
    ]);
  }

  static async countUnread(projectId: string): Promise<number> {
    const res = await query(
      `SELECT COUNT(*)::int AS n FROM project_client_feedback WHERE project_id = $1 AND read_at IS NULL`,
      [projectId]
    );
    return res.rows[0]?.n || 0;
  }
}

export class ProjectWorkspaceModel {
  static async findProjectWithTenant(projectId: string): Promise<any | null> {
    const res = await query(
      `SELECT p.*, t.name AS tenant_name, t.logo_url AS tenant_logo_url, t.is_active AS tenant_is_active,
              c.name AS client_name
       FROM projects p
       JOIN tenants t ON t.id = p.tenant_id
       LEFT JOIN clients c ON c.id = p.client_id
       WHERE p.id = $1
       LIMIT 1`,
      [projectId]
    );
    return res.rows[0] || null;
  }

  static async listTasks(projectId: string): Promise<any[]> {
    const res = await query(
      `SELECT t.id, t.title, t.description, t.status, t.priority, t.start_date, t.due_date, t.progress_pct,
              t.completed_at, t.assigned_to_id, u.first_name, u.last_name
       FROM tasks t
       LEFT JOIN users u ON u.id = t.assigned_to_id
       WHERE t.project_id = $1
       ORDER BY t.due_date ASC NULLS LAST, t.created_at ASC`,
      [projectId]
    );
    return res.rows;
  }

  static async findTask(taskId: string, projectId: string): Promise<any | null> {
    const res = await query(`SELECT * FROM tasks WHERE id = $1 AND project_id = $2 LIMIT 1`, [taskId, projectId]);
    return res.rows[0] || null;
  }

  static async listDocuments(projectId: string): Promise<any[]> {
    const res = await query(
      `SELECT pd.id, pd.name, pd.file_size, pd.file_type, pd.created_at
       FROM project_documents pd
       WHERE pd.project_id = $1
       ORDER BY pd.created_at DESC`,
      [projectId]
    );
    return res.rows;
  }

  /** Invoices a client may see and pay: issued ones only (no drafts, cancelled or void). */
  static async listClientInvoices(projectId: string): Promise<any[]> {
    const res = await query(
      `SELECT i.id, i.invoice_number, i.status, i.issue_date, i.due_date, i.total_amount, i.amount_paid,
              i.balance_due, i.currency, COALESCE(i.public_token, i.id) AS portal_token,
              (SELECT COUNT(*) FROM payments pay WHERE pay.invoice_id = i.id AND pay.status = 'COMPLETED')::int AS payment_count
       FROM invoices i
       WHERE i.project_id = $1 AND i.status NOT IN ('DRAFT', 'CANCELLED', 'VOID')
       ORDER BY i.created_at DESC`,
      [projectId]
    );
    return res.rows;
  }
}
