// ══════════════════════════════════════════════════════════════════════
// Firebase Cloud Messaging (FCM) Push Sender
// Delivers one notification to every registered device of a user:
// browsers & installed PWAs (Chrome, Edge, Firefox, Safari incl. iOS 16.4+
// home-screen apps), desktop PWAs, and native Android/iOS shells.
// Invalid / expired tokens are pruned automatically.
// ══════════════════════════════════════════════════════════════════════

import fs from 'fs';
import type { App } from 'firebase-admin/app';
import type { Message } from 'firebase-admin/messaging';
import appConfig from '../config/app';
import logger from '../utils/logger';
import { PushDeviceTokenModel, PushDeviceTokenRow } from '../models/userNotification.model';

const pushLogger = logger.child('PushService');

export interface PushPayload {
  notificationId: string;
  type: string;
  title: string;
  body: string;
  url?: string | null;
  tag?: string | null;
}

export interface PushSendResult {
  attempted: number;
  delivered: number;
  pruned: number;
}

// Tokens FCM reports as permanently invalid: remove them so we stop sending to dead devices.
const DEAD_TOKEN_CODES = new Set([
  'messaging/registration-token-not-registered',
  'messaging/invalid-registration-token',
  'messaging/invalid-argument',
]);

let firebaseApp: App | null = null;
let initAttempted = false;

function loadServiceAccount(): Record<string, any> | null {
  const cfg = appConfig.firebase;
  try {
    if (cfg.serviceAccountJson) {
      const raw = cfg.serviceAccountJson.trim();
      const json = raw.startsWith('{') ? raw : Buffer.from(raw, 'base64').toString('utf8');
      return JSON.parse(json);
    }
    if (cfg.serviceAccountPath && fs.existsSync(cfg.serviceAccountPath)) {
      return JSON.parse(fs.readFileSync(cfg.serviceAccountPath, 'utf8'));
    }
    if (cfg.projectId && cfg.clientEmail && cfg.privateKey) {
      return { project_id: cfg.projectId, client_email: cfg.clientEmail, private_key: cfg.privateKey };
    }
  } catch (err: any) {
    pushLogger.error('Could not read Firebase service account credentials', { error: err?.message });
  }
  return null;
}

function getFirebaseApp(): App | null {
  if (firebaseApp || initAttempted) return firebaseApp;
  initAttempted = true;

  const serviceAccount = loadServiceAccount();
  if (!serviceAccount) {
    pushLogger.info('Firebase credentials not configured; push delivery disabled (in-app notifications still work)');
    return null;
  }

  try {
    // Lazy require keeps startup fast and lets the app run without Firebase configured.
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { initializeApp, cert, getApps } = require('firebase-admin/app');
    const existing = getApps().find((a: App) => a.name === 'pm-erp-push');
    firebaseApp =
      existing ||
      initializeApp(
        {
          credential: cert({
            projectId: serviceAccount.project_id,
            clientEmail: serviceAccount.client_email,
            privateKey: serviceAccount.private_key,
          }),
          projectId: serviceAccount.project_id,
        },
        'pm-erp-push'
      );
    pushLogger.info('Firebase Cloud Messaging initialised', { projectId: serviceAccount.project_id });
  } catch (err: any) {
    pushLogger.error('Firebase initialisation failed', { error: err?.message });
    firebaseApp = null;
  }
  return firebaseApp;
}

export function isPushServerConfigured(): boolean {
  return getFirebaseApp() !== null;
}

/** Public browser config for the Firebase JS SDK, or null when web push is not set up. */
export function getWebPushClientConfig(): Record<string, string> | null {
  const web = appConfig.firebase.web;
  if (!web.apiKey || !web.projectId || !web.messagingSenderId || !web.appId || !web.vapidKey) {
    return null;
  }
  return {
    apiKey: web.apiKey,
    authDomain: web.authDomain || `${web.projectId}.firebaseapp.com`,
    projectId: web.projectId,
    messagingSenderId: web.messagingSenderId,
    appId: web.appId,
    vapidKey: web.vapidKey,
  };
}

function absoluteUrl(url?: string | null): string {
  const base = String(appConfig.appUrl || '').replace(/\/$/, '');
  if (!url) return `${base}/notifications`;
  if (/^https?:\/\//i.test(url)) return url;
  return `${base}${url.startsWith('/') ? '' : '/'}${url}`;
}

/**
 * Build the per-device FCM message.
 * Web tokens get a data-only message so our service worker controls display
 * (consistent across Chrome/Edge/Firefox/Safari and required for iOS PWAs).
 * Native tokens get a notification block so the OS shows it while the app is closed.
 */
function buildMessage(device: PushDeviceTokenRow, payload: PushPayload): Message {
  const link = absoluteUrl(payload.url);
  const data: Record<string, string> = {
    notificationId: payload.notificationId,
    type: payload.type,
    title: payload.title,
    body: payload.body,
    url: link,
    tag: payload.tag || payload.type,
    icon: '/icons/icon-192x192.png',
    badge: '/icons/icon-96x96.png',
  };

  if (device.platform === 'android' || device.platform === 'ios') {
    return {
      token: device.token,
      data,
      notification: { title: payload.title, body: payload.body },
      android: {
        priority: 'high',
        notification: { tag: data.tag, clickAction: 'FLUTTER_NOTIFICATION_CLICK', channelId: 'default' },
      },
      apns: {
        headers: { 'apns-priority': '10' },
        payload: { aps: { sound: 'default', 'thread-id': data.tag } },
      },
    };
  }

  return {
    token: device.token,
    data,
    webpush: {
      headers: { Urgency: 'high', TTL: String(60 * 60 * 24) },
      fcmOptions: { link },
    },
  };
}

export class PushService {
  static async sendToUser(userId: string, payload: PushPayload): Promise<PushSendResult> {
    const result: PushSendResult = { attempted: 0, delivered: 0, pruned: 0 };
    const app = getFirebaseApp();
    if (!app) return result;

    const devices = await PushDeviceTokenModel.findByUser(userId);
    if (devices.length === 0) return result;

    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { getMessaging } = require('firebase-admin/messaging');
    const messages = devices.map((d) => buildMessage(d, payload));
    result.attempted = messages.length;

    try {
      const response = await getMessaging(app).sendEach(messages);
      const deadTokens: string[] = [];
      response.responses.forEach((r: any, idx: number) => {
        if (r.success) {
          result.delivered++;
        } else if (r.error && DEAD_TOKEN_CODES.has(r.error.code)) {
          deadTokens.push(devices[idx].token);
        } else if (r.error) {
          pushLogger.warn('FCM delivery failed for a device', {
            userId,
            platform: devices[idx].platform,
            code: r.error.code,
            error: r.error.message,
          });
        }
      });
      if (deadTokens.length) {
        result.pruned = await PushDeviceTokenModel.deleteTokens(deadTokens);
      }
    } catch (err: any) {
      pushLogger.error('FCM sendEach failed', { userId, error: err?.message });
    }
    return result;
  }
}

export default PushService;
