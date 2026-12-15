// ══════════════════════════════════════════════════════════════════════
// Platform Maintenance Middleware (global, runs before every route)
//  1. Exposes the live maintenance state to templates for the banner.
//  2. While an active window has "halt edits" on, refuses create / edit /
//     delete requests (and create/edit form pages) from everyone except
//     platform admins, with a message saying maintenance is underway.
// ══════════════════════════════════════════════════════════════════════

import { Request, Response, NextFunction } from 'express';
import { UserModel } from '../models/user.model';
import {
  PlatformMaintenanceService,
  isBlockedDuringLockdown,
  lockdownMessage,
  formatDuration,
} from '../services/platformMaintenance.service';
import { formatUtc } from '../utils/zonedTime';

function wantsJson(req: Request): boolean {
  return (
    req.xhr ||
    String(req.headers.accept || '').includes('application/json') ||
    Boolean(req.is && req.is('application/json'))
  );
}

/** Platform admins keep full access so they can work on the platform and end the window. */
async function isPlatformAdmin(req: Request): Promise<boolean> {
  const session = req.session as any;
  if (!session?.userId) return false;
  if (session.role) return session.role === 'SUPER_ADMIN';
  // Older sessions may lack the cached role: look it up once.
  const user = await UserModel.findById(session.userId).catch(() => null);
  return user?.role === 'SUPER_ADMIN';
}

/** Send the user back to where they came from, unless that is the page being refused. */
function safeBackUrl(req: Request): string {
  const referer = String(req.get('referer') || '');
  try {
    const url = new URL(referer);
    const host = req.get('host');
    if (host && url.host === host && url.pathname !== req.path && !isBlockedDuringLockdown('GET', url.pathname)) {
      return url.pathname + url.search;
    }
  } catch {
    // no or invalid referer
  }
  return '/dashboard';
}

export async function platformMaintenance(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const live = await PlatformMaintenanceService.getLive();
    res.locals.platformMaintenance = live;
    res.locals.formatUtc = formatUtc;
    res.locals.formatMaintenanceDuration = formatDuration;

    if (!live.lockdown || !isBlockedDuringLockdown(req.method, req.originalUrl)) {
      next();
      return;
    }
    if (await isPlatformAdmin(req)) {
      next();
      return;
    }

    const message = lockdownMessage(live.lockdownEndsAt);
    const retryAfter = live.lockdownEndsAt
      ? Math.max(60, Math.ceil((live.lockdownEndsAt.getTime() - Date.now()) / 1000))
      : 600;
    res.set('Retry-After', String(retryAfter));
    res.set('X-Platform-Maintenance', '1');
    res.set('Cache-Control', 'no-store');

    if (wantsJson(req)) {
      res.status(503).json({ success: false, maintenance: true, message });
      return;
    }
    if (!req.session) {
      res.status(503).type('text').send(message);
      return;
    }
    req.flash('warning', message);
    res.redirect(303, safeBackUrl(req));
  } catch (error) {
    next(error);
  }
}

export default platformMaintenance;
