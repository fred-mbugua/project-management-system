// ══════════════════════════════════════════════════════════════════════
// Authentication Routes
// Login, Register, Logout
// ══════════════════════════════════════════════════════════════════════

import { Router } from 'express';
import { AuthController } from '../controllers/AuthController';
import { redirectIfAuth } from '../middleware/auth';
import { limiters } from '../middleware/rateLimit';

const router = Router();
const authController = new AuthController();

// Login
router.get('/login', redirectIfAuth, authController.showLogin);
router.post('/login', redirectIfAuth, limiters.loginByIp, limiters.loginByAccount, authController.handleLogin);

// Google OAuth 2.0 Sign-In & Sign-Up
router.get('/google', redirectIfAuth, authController.startGoogleAuth);
router.get('/google/callback', authController.handleGoogleCallback);

// Register (Tenant Onboarding)
router.get('/register', redirectIfAuth, authController.showRegister);
router.post('/register', redirectIfAuth, limiters.register, authController.handleRegister);

// Logout
router.post('/logout', authController.handleLogout);

export default router;
