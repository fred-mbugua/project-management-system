// ══════════════════════════════════════════════════════════════════════
// Application Configuration Constants
// ══════════════════════════════════════════════════════════════════════

import dotenv from 'dotenv';
dotenv.config();

/**
 * Normalize env values by stripping accidental surrounding quotes or trailing commas.
 */
function cleanEnvString(raw: string | undefined, fallback: string = ''): string {
  if (!raw) return fallback;
  const cleaned = raw.trim().replace(/,+$/, '').trim().replace(/^['"]|['"]$/g, '').trim();
  return cleaned || fallback;
}

function parsePositiveFloat(raw: string | undefined, fallback: number): number {
  const parsed = parseFloat(cleanEnvString(raw));
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export const appConfig = {
  // Application
  nodeEnv: process.env.NODE_ENV || 'development',
  port: parseInt(process.env.PORT || '3000', 10),
  appName: process.env.APP_NAME || 'PM & ERP SaaS',
  appUrl: process.env.APP_URL || 'http://localhost:3000',

  // Session
  sessionSecret: process.env.SESSION_SECRET || 'default-session-secret-change-me',
  sessionMaxAge: parseInt(process.env.SESSION_MAX_AGE || '86400000', 10),

  // JWT
  jwtSecret: process.env.JWT_SECRET || 'default-jwt-secret-change-me',
  jwtExpiresIn: process.env.JWT_EXPIRES_IN || '24h',

  // Database
  databaseUrl: process.env.DATABASE_URL || '',
  // Direct PostgreSQL connection (bypassing PgBouncer) for features that need a session:
  // the job worker's LISTEN connection. Defaults to DATABASE_URL.
  databaseDirectUrl: process.env.DATABASE_DIRECT_URL || process.env.DATABASE_URL || '',

  // Daraja (Platform-Level)
  daraja: {
    environment: process.env.DARAJA_ENVIRONMENT || 'sandbox',
    consumerKey: process.env.DARAJA_CONSUMER_KEY || '',
    consumerSecret: process.env.DARAJA_CONSUMER_SECRET || '',
    passkey: process.env.DARAJA_PASSKEY || '',
    shortcode: process.env.DARAJA_SHORTCODE || '174379',
    shortcodeType: process.env.DARAJA_SHORTCODE_TYPE || 'PAYBILL',
    callbackUrl: process.env.DARAJA_CALLBACK_URL || 'http://localhost:3000/api/mpesa/callback',
    get baseUrl(): string {
      return this.environment === 'production'
        ? 'https://api.safaricom.co.ke'
        : 'https://sandbox.safaricom.co.ke';
    },
  },

  // PayPal (Platform-Level)
  paypal: {
    enabled: cleanEnvString(process.env.PAYPAL_ENABLED).toLowerCase() === 'true',
    environment: (cleanEnvString(process.env.PAYPAL_ENVIRONMENT, 'sandbox').toLowerCase() === 'production'
      ? 'production'
      : 'sandbox') as 'sandbox' | 'production',
    businessEmail: cleanEnvString(process.env.PAYPAL_BUSINESS_EMAIL),
    clientId: cleanEnvString(process.env.PAYPAL_CLIENT_ID),
    clientSecret: cleanEnvString(process.env.PAYPAL_CLIENT_SECRET),
    currency: cleanEnvString(process.env.PAYPAL_CURRENCY, 'USD').toUpperCase(),
    exchangeRate: parsePositiveFloat(process.env.PAYPAL_EXCHANGE_RATE, 130.00),
  },

  // Email (SMTP)
  smtp: {
    host: process.env.SMTP_HOST || 'smtp.gmail.com',
    port: parseInt(process.env.SMTP_PORT || '587', 10),
    secure: process.env.SMTP_SECURE === 'true',
    user: process.env.SMTP_USER || '',
    pass: process.env.SMTP_PASS || '',
    from: process.env.SMTP_FROM || 'PM & ERP SaaS <noreply@pmerp.local>',
  },

  // SMS (Africa's Talking)
  sms: {
    apiKey: process.env.AT_API_KEY || '',
    username: process.env.AT_USERNAME || 'sandbox',
    senderId: process.env.AT_SENDER_ID || 'PMERP',
  },

  // Redis
  redis: {
    host: process.env.REDIS_HOST || '127.0.0.1',
    port: parseInt(process.env.REDIS_PORT || '6379', 10),
    password: process.env.REDIS_PASSWORD || undefined,
  },

  // Uploads
  uploadDir: process.env.UPLOAD_DIR || 'public/uploads',
  maxFileSize: parseInt(process.env.MAX_FILE_SIZE || '10485760', 10),

  // Cloudflare R2 Object Storage
  r2: {
    accountId: process.env.R2_ACCOUNT_ID || '',
    accessKeyId: process.env.R2_ACCESS_KEY_ID || '',
    secretAccessKey: process.env.R2_SECRET_ACCESS_KEY || '',
    bucketName: process.env.R2_BUCKET_NAME || 'pm-erp-storage',
    publicUrl: process.env.R2_PUBLIC_URL || '',
  },

  // Google OAuth 2.0
  google: {
    clientId: cleanEnvString(process.env.GOOGLE_CLIENT_ID),
    clientSecret: cleanEnvString(process.env.GOOGLE_CLIENT_SECRET),
    callbackUrl: cleanEnvString(process.env.GOOGLE_CALLBACK_URL),
  },

  // Firebase Cloud Messaging (push notifications for web, PWA, Android, iOS & desktop)
  firebase: {
    // Server side: either the whole service-account JSON (raw or base64), a path to it,
    // or the three separate fields below.
    serviceAccountJson: cleanEnvString(process.env.FIREBASE_SERVICE_ACCOUNT_JSON),
    serviceAccountPath: cleanEnvString(process.env.FIREBASE_SERVICE_ACCOUNT_PATH),
    projectId: cleanEnvString(process.env.FIREBASE_PROJECT_ID),
    clientEmail: cleanEnvString(process.env.FIREBASE_CLIENT_EMAIL),
    privateKey: cleanEnvString(process.env.FIREBASE_PRIVATE_KEY).replace(/\\n/g, '\n'),
    // Browser side (public web-app config from Firebase console > Project settings > General)
    web: {
      apiKey: cleanEnvString(process.env.FIREBASE_WEB_API_KEY),
      authDomain: cleanEnvString(process.env.FIREBASE_WEB_AUTH_DOMAIN),
      projectId: cleanEnvString(process.env.FIREBASE_WEB_PROJECT_ID || process.env.FIREBASE_PROJECT_ID),
      messagingSenderId: cleanEnvString(process.env.FIREBASE_WEB_MESSAGING_SENDER_ID),
      appId: cleanEnvString(process.env.FIREBASE_WEB_APP_ID),
      // Cloud Messaging > Web Push certificates > Key pair
      vapidKey: cleanEnvString(process.env.FIREBASE_WEB_VAPID_KEY),
    },
  },

  // Encryption (for tenant Daraja credentials)
  encryption: {
    key: process.env.ENCRYPTION_KEY || 'default-encryption-key-change-me!!',
    iv: process.env.ENCRYPTION_IV || 'default-iv-16byte',
  },
} as const;

export default appConfig;
