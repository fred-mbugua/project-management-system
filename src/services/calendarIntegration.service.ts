// ══════════════════════════════════════════════════════════════════════
// Calendar External Integration Service
// 1. Universal RFC 5545 iCalendar (.ics) subscription feeds & exports
//    (Google Calendar, Apple Calendar, Outlook, Thunderbird, Nextcloud)
// 2. Direct Google Calendar OAuth 2.0 + PKCE Push Sync (deduplicated)
// ══════════════════════════════════════════════════════════════════════

import crypto from 'crypto';
import axios from 'axios';
import appConfig from '../config/app';
import PlatformPaymentSettingsModel from '../models/platformSettings.model';
import { CalendarModel } from '../models/calendar.model';
import { CalendarService, CalendarEventItem } from './calendar.service';
import { buildIcsCalendar, IcsEventInput } from '../utils/ics';
import { encryptSecret, decryptSecret, generateSecureToken } from '../utils/crypto';
import logger from '../utils/logger';

const syncLogger = logger.child('CalendarIntegrationService');

const GOOGLE_CALENDAR_SCOPE =
  'https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/userinfo.email';

function toIcsInputs(events: CalendarEventItem[], baseUrl: string): IcsEventInput[] {
  return events.map((ev) => ({
    uid: ev.uid,
    title: ev.title,
    description: ev.description,
    location: ev.location || undefined,
    url: `${baseUrl}${ev.link}`,
    category: ev.categoryLabel,
    start: ev.date,
    end: ev.endDate,
    allDay: ev.allDay,
    alarmMinutesBefore: ev.type === 'INVOICE' || ev.type === 'TASK' ? 1440 : 60,
  }));
}

export class CalendarIntegrationService {
  static getBaseUrl(): string {
    return (process.env.APP_URL || appConfig.appUrl || 'http://localhost:3000').replace(/\/$/, '');
  }

  static async getGoogleOAuthCredentials(): Promise<{
    configured: boolean;
    clientId: string;
    clientSecret: string;
    redirectUri: string;
  }> {
    const settings = await PlatformPaymentSettingsModel.getSettings();
    const clientId = (settings.googleClientId || appConfig.google.clientId || '').trim();
    const clientSecret = (settings.googleClientSecret || appConfig.google.clientSecret || '').trim();
    const redirectUri = `${this.getBaseUrl()}/calendar/integrations/google/callback`;
    return {
      configured: Boolean(clientId && clientSecret),
      clientId,
      clientSecret,
      redirectUri,
    };
  }

  static async getIntegrationsStatus(params: { tenantId: string; userId: string }) {
    const [feed, googleIntegration, googleOauth] = await Promise.all([
      CalendarModel.findOrCreateFeed(params.tenantId, params.userId, generateSecureToken(32)),
      CalendarModel.findIntegration(params.tenantId, params.userId, 'GOOGLE'),
      this.getGoogleOAuthCredentials(),
    ]);

    const baseUrl = this.getBaseUrl();
    const icalHttpsUrl = `${baseUrl}/calendar/feed/${feed.token}.ics`;
    const icalWebcalUrl = icalHttpsUrl.replace(/^https?:\/\//i, 'webcal://');
    const googleSubscribeUrl = `https://calendar.google.com/calendar/r?cid=${encodeURIComponent(icalWebcalUrl)}`;
    const outlookSubscribeUrl = `https://outlook.live.com/calendar/0/addfromweb?url=${encodeURIComponent(icalHttpsUrl)}&name=${encodeURIComponent(appConfig.appName + ' Calendar')}`;

    return {
      feed: {
        isActive: feed.isActive,
        includeProjects: feed.includeProjects,
        includeTasks: feed.includeTasks,
        includeInvoices: feed.includeInvoices,
        includeMaintenance: feed.includeMaintenance,
        includeCustom: feed.includeCustom,
        lastAccessedAt: feed.lastAccessedAt,
        icalHttpsUrl,
        icalWebcalUrl,
        googleSubscribeUrl,
        outlookSubscribeUrl,
      },
      google: {
        oauthConfigured: googleOauth.configured,
        redirectUri: googleOauth.redirectUri,
        connected: Boolean(googleIntegration),
        externalEmail: googleIntegration?.externalEmail || null,
        calendarId: googleIntegration?.externalCalendarId || 'primary',
        lastSyncedAt: googleIntegration?.lastSyncedAt || null,
        lastSyncStatus: googleIntegration?.lastSyncStatus || null,
        lastSyncError: googleIntegration?.lastSyncError || null,
      },
    };
  }

  static async rotateFeedToken(tenantId: string, userId: string) {
    const newToken = generateSecureToken(32);
    const feed = await CalendarModel.rotateFeedToken(tenantId, userId, newToken);
    const baseUrl = this.getBaseUrl();
    const icalHttpsUrl = `${baseUrl}/calendar/feed/${feed.token}.ics`;
    return {
      icalHttpsUrl,
      icalWebcalUrl: icalHttpsUrl.replace(/^https?:\/\//i, 'webcal://'),
    };
  }

  static async updateFeedPreferences(
    tenantId: string,
    userId: string,
    body: Record<string, any>
  ) {
    const toBool = (v: any) => v === true || v === 'true' || v === '1' || v === 'on';
    return CalendarModel.updateFeedPreferences(tenantId, userId, {
      isActive: body.isActive !== undefined ? toBool(body.isActive) : undefined,
      includeProjects: body.includeProjects !== undefined ? toBool(body.includeProjects) : undefined,
      includeTasks: body.includeTasks !== undefined ? toBool(body.includeTasks) : undefined,
      includeInvoices: body.includeInvoices !== undefined ? toBool(body.includeInvoices) : undefined,
      includeMaintenance: body.includeMaintenance !== undefined ? toBool(body.includeMaintenance) : undefined,
      includeCustom: body.includeCustom !== undefined ? toBool(body.includeCustom) : undefined,
    });
  }

  /**
   * Public tokenized iCal feed generator (authenticated via 64-char revocable feed token).
   */
  static async generateFeedIcsByToken(token: string): Promise<{
    found: boolean;
    ics?: string;
    calendarName?: string;
  }> {
    const cleanToken = String(token || '').trim();
    if (!/^[a-f0-9]{32,128}$/i.test(cleanToken)) {
      return { found: false };
    }

    const record = await CalendarModel.findActiveFeedByTokenWithUser(cleanToken);
    if (!record || !record.tenantIsActive) {
      return { found: false };
    }

    await CalendarModel.touchFeedAccess(record.feed.id).catch(() => {});

    const now = new Date();
    const startDate = new Date(now.getFullYear(), now.getMonth() - 2, 1);
    const endDate = new Date(now.getFullYear(), now.getMonth() + 12, 0);

    const events = await CalendarService.getTimelineEvents({
      user: record.user,
      tenantId: record.feed.tenantId,
      startDate,
      endDate,
      filters: {
        includeProjects: record.feed.includeProjects,
        includeTasks: record.feed.includeTasks,
        includeInvoices: record.feed.includeInvoices,
        includeMaintenance: record.feed.includeMaintenance,
        includeCustom: record.feed.includeCustom,
      },
    });

    const calendarName = `${record.tenantName} — Operations Calendar`;
    const ics = buildIcsCalendar({
      calendarName,
      calendarDescription: `Deadlines and milestones from ${record.tenantName}`,
      events: toIcsInputs(events, this.getBaseUrl()),
    });

    return { found: true, ics, calendarName };
  }

  /**
   * Generate a full .ics export for the currently logged-in user
   */
  static async generateUserExportIcs(params: {
    user: any;
    tenantId?: string;
    tenantName?: string;
  }): Promise<string> {
    const now = new Date();
    const startDate = new Date(now.getFullYear(), now.getMonth() - 3, 1);
    const endDate = new Date(now.getFullYear(), now.getMonth() + 12, 0);
    const events = await CalendarService.getTimelineEvents({
      user: params.user,
      tenantId: params.tenantId,
      startDate,
      endDate,
    });
    return buildIcsCalendar({
      calendarName: `${params.tenantName || appConfig.appName} — Calendar`,
      events: toIcsInputs(events, this.getBaseUrl()),
    });
  }

  /**
   * Generate a single-event .ics download for Apple Calendar / Outlook Desktop
   */
  static async generateSingleEventIcs(params: {
    user: any;
    tenantId?: string;
    type: string;
    id: string;
  }): Promise<{ found: boolean; ics?: string; filename?: string }> {
    const events = await CalendarService.getTimelineEvents({
      user: params.user,
      tenantId: params.tenantId,
    });
    const match = events.find((e) => e.type === params.type.toUpperCase() && e.id === params.id);
    if (!match) return { found: false };

    const ics = buildIcsCalendar({
      calendarName: appConfig.appName,
      events: toIcsInputs([match], this.getBaseUrl()),
    });
    const safeSlug = match.shortTitle.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'event';
    return { found: true, ics, filename: `${safeSlug}.ics` };
  }

  // ──────────────────────────────────────────────
  // Direct Google Calendar OAuth 2.0 + PKCE Sync
  // ──────────────────────────────────────────────

  static async prepareGoogleCalendarConnect(): Promise<{
    configured: boolean;
    authUrl?: string;
    oauthSession?: { state: string; codeVerifier: string; expiresAt: number };
  }> {
    const creds = await this.getGoogleOAuthCredentials();
    if (!creds.configured) {
      return { configured: false };
    }

    const state = crypto.randomBytes(32).toString('hex');
    const codeVerifier = crypto.randomBytes(32).toString('base64url');
    const codeChallenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url');

    const authUrl = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    authUrl.searchParams.set('client_id', creds.clientId);
    authUrl.searchParams.set('redirect_uri', creds.redirectUri);
    authUrl.searchParams.set('response_type', 'code');
    authUrl.searchParams.set('scope', GOOGLE_CALENDAR_SCOPE);
    authUrl.searchParams.set('access_type', 'offline');
    authUrl.searchParams.set('prompt', 'consent');
    authUrl.searchParams.set('state', state);
    authUrl.searchParams.set('code_challenge', codeChallenge);
    authUrl.searchParams.set('code_challenge_method', 'S256');

    return {
      configured: true,
      authUrl: authUrl.toString(),
      oauthSession: {
        state,
        codeVerifier,
        expiresAt: Date.now() + 10 * 60 * 1000,
      },
    };
  }

  static async completeGoogleCalendarCallback(params: {
    tenantId: string;
    userId: string;
    oauthSession: any;
    returnedState: string;
    code: string;
    oauthError: string;
  }): Promise<{ success: boolean; error?: string; email?: string }> {
    if (params.oauthError) {
      return { success: false, error: 'Google Calendar authorization was cancelled.' };
    }

    const { oauthSession, returnedState, code } = params;
    if (
      !oauthSession ||
      !oauthSession.state ||
      !returnedState ||
      Date.now() > Number(oauthSession.expiresAt || 0) ||
      oauthSession.state.length !== returnedState.length ||
      !crypto.timingSafeEqual(Buffer.from(oauthSession.state), Buffer.from(returnedState))
    ) {
      return { success: false, error: 'Google Calendar session expired or invalid. Please try again.' };
    }

    if (!code) {
      return { success: false, error: 'Missing authorization code from Google.' };
    }

    const creds = await this.getGoogleOAuthCredentials();
    if (!creds.configured) {
      return { success: false, error: 'Google OAuth credentials are not configured.' };
    }

    const tokenBody = new URLSearchParams({
      code,
      client_id: creds.clientId,
      client_secret: creds.clientSecret,
      redirect_uri: creds.redirectUri,
      grant_type: 'authorization_code',
      code_verifier: oauthSession.codeVerifier,
    });

    const tokenRes = await axios.post('https://oauth2.googleapis.com/token', tokenBody.toString(), {
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      timeout: 10000,
    });

    const accessToken = tokenRes.data?.access_token;
    const refreshToken = tokenRes.data?.refresh_token || null;
    const expiresIn = Number(tokenRes.data?.expires_in) || 3500;
    if (!accessToken) {
      return { success: false, error: 'Google did not return an access token.' };
    }

    let externalEmail: string | null = null;
    try {
      const profileRes = await axios.get('https://openidconnect.googleapis.com/v1/userinfo', {
        headers: { Authorization: `Bearer ${accessToken}` },
        timeout: 8000,
      });
      externalEmail = profileRes.data?.email || null;
    } catch {
      // Non-fatal
    }

    const accessTokenEnc = encryptSecret(accessToken);
    if (!accessTokenEnc) {
      return { success: false, error: 'Failed to securely encrypt OAuth token.' };
    }
    const refreshTokenEnc = refreshToken ? encryptSecret(refreshToken) : null;

    await CalendarModel.upsertIntegration({
      tenantId: params.tenantId,
      userId: params.userId,
      provider: 'GOOGLE',
      externalEmail,
      externalCalendarId: 'primary',
      accessTokenEnc,
      refreshTokenEnc,
      tokenExpiresAt: new Date(Date.now() + expiresIn * 1000),
      syncEnabled: true,
    });

    return { success: true, email: externalEmail || undefined };
  }

  private static async getValidGoogleAccessToken(integration: any): Promise<string | null> {
    const currentAccess = decryptSecret(integration.accessTokenEnc);
    const expiresAt = integration.tokenExpiresAt ? new Date(integration.tokenExpiresAt).getTime() : 0;

    if (currentAccess && expiresAt > Date.now() + 60_000) {
      return currentAccess;
    }

    const refreshToken = decryptSecret(integration.refreshTokenEnc);
    if (!refreshToken) {
      return currentAccess;
    }

    const creds = await this.getGoogleOAuthCredentials();
    if (!creds.configured) return null;

    const params = new URLSearchParams({
      client_id: creds.clientId,
      client_secret: creds.clientSecret,
      refresh_token: refreshToken,
      grant_type: 'refresh_token',
    });

    const res = await axios.post('https://oauth2.googleapis.com/token', params.toString(), {
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      timeout: 10000,
    });

    const freshToken = res.data?.access_token;
    const expiresIn = Number(res.data?.expires_in) || 3500;
    if (!freshToken) return null;

    const freshEnc = encryptSecret(freshToken);
    if (freshEnc) {
      await CalendarModel.updateIntegrationTokens(
        integration.id,
        freshEnc,
        new Date(Date.now() + expiresIn * 1000)
      );
    }
    return freshToken;
  }

  /**
   * Push upcoming workspace events to the user's Google Calendar (deduplicated via sync map).
   */
  static async syncToGoogleCalendar(params: {
    tenantId: string;
    user: any;
  }): Promise<{ success: boolean; created: number; updated: number; failed: number; message: string }> {
    const integration = await CalendarModel.findIntegration(params.tenantId, params.user.id, 'GOOGLE');
    if (!integration) {
      return {
        success: false,
        created: 0,
        updated: 0,
        failed: 0,
        message: 'Google Calendar is not connected. Connect your Google account first.',
      };
    }

    try {
      const accessToken = await this.getValidGoogleAccessToken(integration);
      if (!accessToken) {
        await CalendarModel.updateIntegrationSyncStatus(
          integration.id,
          'AUTH_REQUIRED',
          'Google authorization expired. Please reconnect.'
        );
        return {
          success: false,
          created: 0,
          updated: 0,
          failed: 0,
          message: 'Google Calendar authorization expired. Please reconnect your Google account.',
        };
      }

      const now = new Date();
      const startDate = new Date(now.getFullYear(), now.getMonth() - 1, 1);
      const endDate = new Date(now.getFullYear(), now.getMonth() + 6, 0);

      const events = await CalendarService.getTimelineEvents({
        user: params.user,
        tenantId: params.tenantId,
        startDate,
        endDate,
      });

      const syncMap = await CalendarModel.findSyncMap(integration.id);
      const calendarId = encodeURIComponent(integration.externalCalendarId || 'primary');
      const headers = {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      };

      let created = 0;
      let updated = 0;
      let failed = 0;

      // Cap single manual sync batch to 60 upcoming items to keep request responsive
      const batch = events.slice(0, 60);

      for (const ev of batch) {
        const key = `${ev.type}:${ev.id}`;
        const existingGoogleId = syncMap.get(key);

        const nextDay = new Date(ev.date.getTime() + 24 * 60 * 60 * 1000);
        const gEventBody: Record<string, any> = {
          summary: ev.title,
          description: ev.description,
          ...(ev.location ? { location: ev.location } : {}),
          ...(ev.allDay
            ? {
                start: { date: ev.date.toISOString().split('T')[0] },
                end: {
                  date: (ev.endDate && ev.endDate > ev.date ? ev.endDate : nextDay)
                    .toISOString()
                    .split('T')[0],
                },
              }
            : {
                start: { dateTime: ev.date.toISOString() },
                end: {
                  dateTime: (
                    ev.endDate && ev.endDate > ev.date
                      ? ev.endDate
                      : new Date(ev.date.getTime() + 60 * 60 * 1000)
                  ).toISOString(),
                },
              }),
        };

        try {
          if (existingGoogleId) {
            await axios.put(
              `https://www.googleapis.com/calendar/v3/calendars/${calendarId}/events/${encodeURIComponent(existingGoogleId)}`,
              gEventBody,
              { headers, timeout: 10000 }
            );
            updated++;
          } else {
            const createRes = await axios.post(
              `https://www.googleapis.com/calendar/v3/calendars/${calendarId}/events`,
              gEventBody,
              { headers, timeout: 10000 }
            );
            if (createRes.data?.id) {
              await CalendarModel.upsertSyncMapEntry(integration.id, ev.type, ev.id, createRes.data.id);
            }
            created++;
          }
        } catch (itemErr: any) {
          failed++;
          syncLogger.warn('Failed to sync individual calendar item to Google', {
            key,
            error: itemErr?.response?.data?.error?.message || itemErr?.message,
          });
        }
      }

      const status = failed > 0 && created + updated === 0 ? 'ERROR' : 'OK';
      await CalendarModel.updateIntegrationSyncStatus(
        integration.id,
        status,
        failed > 0 ? `${failed} event(s) could not be synced.` : null
      );

      return {
        success: status === 'OK',
        created,
        updated,
        failed,
        message: `Synced with Google Calendar: ${created} added, ${updated} updated${failed > 0 ? `, ${failed} failed` : ''}.`,
      };
    } catch (err: any) {
      const msg = err?.response?.data?.error?.message || err?.message || 'Google Calendar sync failed.';
      await CalendarModel.updateIntegrationSyncStatus(integration.id, 'ERROR', msg).catch(() => {});
      return { success: false, created: 0, updated: 0, failed: 0, message: msg };
    }
  }

  static async disconnectGoogleCalendar(tenantId: string, userId: string): Promise<void> {
    const existing = await CalendarModel.findIntegration(tenantId, userId, 'GOOGLE');
    if (existing) {
      const token = decryptSecret(existing.accessTokenEnc);
      if (token) {
        axios
          .post(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(token)}`, null, {
            timeout: 5000,
          })
          .catch(() => {});
      }
      await CalendarModel.deleteIntegration(tenantId, userId, 'GOOGLE');
    }
  }
}

export default CalendarIntegrationService;
