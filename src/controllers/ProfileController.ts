// ══════════════════════════════════════════════════════════════════════
// Profile Controller (Thin HTTP Layer)
// ══════════════════════════════════════════════════════════════════════

import { Request, Response, NextFunction } from 'express';
import { AuditAction } from '../models/types';
import { ProfileService } from '../services/profile.service';
import ActionLogService from '../services/actionLog.service';
import logger from '../utils/logger';

const profileLogger = logger.child('ProfileController');

export class ProfileController {
  showProfile = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const userId = req.session?.userId;
      if (!userId) {
        req.flash('error', 'Please log in to view your profile.');
        res.redirect('/auth/login');
        return;
      }

      const user = await ProfileService.getUserProfile(userId);
      if (!user) {
        req.flash('error', 'User profile not found.');
        res.redirect('/dashboard');
        return;
      }

      res.render('pages/profile/index', {
        title: 'My profile',
        user,
      });
    } catch (error) {
      profileLogger.error('Error fetching user profile', { error: String(error) });
      next(error);
    }
  };

  updateContact = async (req: Request, res: Response, _next: NextFunction): Promise<void> => {
    try {
      const userId = req.session?.userId;
      if (!userId) {
        req.flash('error', 'Session expired. Please log in.');
        res.redirect('/auth/login');
        return;
      }

      const result = await ProfileService.updateContact(userId, req.body);
      if (!result.success || !result.updatedUser) {
        req.flash('error', result.error || 'Invalid input provided.');
        res.redirect('/profile');
        return;
      }

      if (req.user) {
        req.user.firstName = result.updatedUser.firstName;
        req.user.lastName = result.updatedUser.lastName;
        req.user.phone = result.updatedUser.phone ?? null;
      }

      await ActionLogService.record(req, {
        action: AuditAction.UPDATE,
        entityType: 'USER',
        entityId: userId,
        description: `User ${result.updatedUser.email} updated contact information`,
        metadata: result.fields,
      });

      profileLogger.info('User profile contact updated', { userId });
      req.flash('success', 'Your contact information has been successfully updated.');
      res.redirect('/profile');
    } catch (error) {
      profileLogger.error('Failed to update contact details', { error: String(error) });
      req.flash('error', 'Failed to update profile information. Please try again.');
      res.redirect('/profile');
    }
  };

  updatePassword = async (req: Request, res: Response, _next: NextFunction): Promise<void> => {
    try {
      const userId = req.session?.userId;
      if (!userId) {
        req.flash('error', 'Session expired. Please log in.');
        res.redirect('/auth/login');
        return;
      }

      const result = await ProfileService.updatePassword(userId, req.body);
      if (!result.success) {
        req.flash('error', result.error || 'Failed to change password.');
        res.redirect(result.redirectToLogin ? '/auth/login' : '/profile');
        return;
      }

      await ActionLogService.record(req, {
        action: AuditAction.UPDATE,
        entityType: 'USER',
        entityId: userId,
        description: `User ${result.userEmail} successfully changed their account password`,
      });

      profileLogger.info('User password successfully changed', { userId });
      req.flash('success', 'Your password has been changed successfully.');
      res.redirect('/profile');
    } catch (error) {
      profileLogger.error('Failed to change password', { error: String(error) });
      req.flash('error', 'An error occurred while changing your password. Please try again.');
      res.redirect('/profile');
    }
  };
}

export default new ProfileController();
