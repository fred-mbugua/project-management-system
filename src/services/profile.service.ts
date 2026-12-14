// ══════════════════════════════════════════════════════════════════════
// Profile Management Service
// Handles profile lookup, contact updates, and password verification/rotation
// ══════════════════════════════════════════════════════════════════════

import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { UserModel } from '../models/user.model';

const updateProfileSchema = z.object({
  firstName: z.string().trim().min(1, 'First name is required').max(100),
  lastName: z.string().trim().min(1, 'Last name is required').max(100),
  phone: z.string().trim().max(50).optional().nullable(),
  mpesaNumber: z.string().trim().max(50).optional().nullable(),
});

const changePasswordSchema = z
  .object({
    currentPassword: z.string().min(1, 'Current password is required'),
    newPassword: z.string().min(8, 'New password must be at least 8 characters').max(128),
    confirmPassword: z.string().min(1, 'Please confirm your new password'),
  })
  .refine((data) => data.newPassword === data.confirmPassword, {
    message: 'New passwords do not match',
    path: ['confirmPassword'],
  });

export class ProfileService {
  static async getUserProfile(userId: string) {
    return UserModel.findByIdWithTenant(userId);
  }

  static async updateContact(userId: string, body: Record<string, any>): Promise<{
    success: boolean;
    error?: string;
    updatedUser?: any;
    fields?: { firstName: string; lastName: string; phone: string | null; mpesaNumber: string | null };
  }> {
    const parseResult = updateProfileSchema.safeParse(body);
    if (!parseResult.success) {
      return {
        success: false,
        error: parseResult.error.issues[0]?.message || 'Invalid input provided.',
      };
    }

    const { firstName, lastName, phone, mpesaNumber } = parseResult.data;
    const updatedUser = await UserModel.updateProfile(userId, {
      firstName,
      lastName,
      phone: phone || null,
      mpesaNumber: mpesaNumber || null,
    });

    return {
      success: true,
      updatedUser,
      fields: { firstName, lastName, phone: phone || null, mpesaNumber: mpesaNumber || null },
    };
  }

  static async updatePassword(userId: string, body: Record<string, any>): Promise<{
    success: boolean;
    error?: string;
    redirectToLogin?: boolean;
    userEmail?: string;
  }> {
    const parseResult = changePasswordSchema.safeParse(body);
    if (!parseResult.success) {
      return {
        success: false,
        error: parseResult.error.issues[0]?.message || 'Invalid password submission.',
      };
    }

    const { currentPassword, newPassword } = parseResult.data;
    const user = await UserModel.findById(userId);
    if (!user) {
      return {
        success: false,
        error: 'User account not found.',
        redirectToLogin: true,
      };
    }

    const isMatch = await bcrypt.compare(currentPassword, user.passwordHash);
    if (!isMatch) {
      return {
        success: false,
        error: 'The current password you entered is incorrect.',
      };
    }

    const newHash = await bcrypt.hash(newPassword, 12);
    await UserModel.updatePassword(userId, newHash);

    return { success: true, userEmail: user.email };
  }
}

export default ProfileService;
