// ══════════════════════════════════════════════════════════════════════
// Public Email Broadcast Endpoints (no login)
//  GET  /e/o/:token.gif     open-tracking pixel
//  GET  /e/c/:token?u=&s=   signed click redirect (no open redirect: HMAC per URL)
//  GET  /e/u/:token         unsubscribe confirmation page
//  POST /e/u/:token         unsubscribe (also RFC 8058 one-click from mail apps)
//  POST /e/u/:token/resubscribe
//  POST /e/u/:token/all       unsubscribe from every email (from a broadcast)
//  GET  /e/p/:token           email preferences for any other email (signed link)
//  POST /e/p/:token           apply a choice (also RFC 8058 one-click)
// ══════════════════════════════════════════════════════════════════════

import { Router, Request, Response } from 'express';
import appConfig from '../config/app';
import { BroadcastModel } from '../models/broadcast.model';
import { verifyClick } from '../services/broadcast.service';
import {
  EmailPreferencesService,
  PreferenceAction,
  STREAM_INFO,
  readPreferenceToken,
} from '../services/emailPreferences.service';
import logger from '../utils/logger';

const router = Router();
const pubLogger = logger.child('BroadcastPublic');

const PIXEL = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');

function escapeHtml(value: string): string {
  return String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);
}

function page(title: string, body: string): string {
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><title>${escapeHtml(title)} - ${escapeHtml(appConfig.appName)}</title>
<style>
body{margin:0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;background:#f4f5f7;color:#1f2937}
.box{max-width:460px;margin:12vh auto;background:#fff;border:1px solid #e5e7eb;border-radius:12px;padding:32px;text-align:center}
h1{font-size:20px;margin:0 0 12px}p{color:#4b5563;line-height:1.6;font-size:15px}
button{background:#4f46e5;color:#fff;border:0;border-radius:8px;padding:11px 20px;font-size:15px;cursor:pointer}
button.link{background:none;color:#4f46e5;text-decoration:underline;padding:0;font-size:14px}
button.secondary{background:#fff;color:#b91c1c;border:1px solid #fca5a5}
a{color:#4f46e5}
.done{background:#ecfdf5;color:#065f46;border-radius:8px;padding:10px 12px;font-size:14px;margin:0 0 16px}
hr{border:0;border-top:1px solid #e5e7eb;margin:24px 0}
.small{font-size:13px;color:#6b7280}
</style></head><body><div class="box">${body}</div></body></html>`;
}

function allEmailsForm(token: string): string {
  return `<hr><p class="small">Or stop all optional emails from ${escapeHtml(appConfig.appName)}, including project invitations. Billing emails and maintenance notices are always sent.</p>
    <form method="POST" action="/e/u/${escapeHtml(token)}/all"><button type="submit" class="secondary">Unsubscribe from all optional emails</button></form>`;
}

router.get('/o/:file', async (req: Request, res: Response) => {
  const token = String(req.params.file || '').replace(/\.gif$/i, '');
  BroadcastModel.recordOpen(token).catch((err) => pubLogger.warn('Open tracking failed', { error: err?.message }));
  res.set({
    'Content-Type': 'image/gif',
    'Cache-Control': 'no-store, no-cache, must-revalidate, private',
    'Content-Length': String(PIXEL.length),
  });
  res.status(200).end(PIXEL);
});

router.get('/c/:token', async (req: Request, res: Response) => {
  const token = String(req.params.token || '');
  const url = typeof req.query.u === 'string' ? req.query.u : '';
  const sig = typeof req.query.s === 'string' ? req.query.s : '';
  if (!url || !/^https?:\/\//i.test(url) || !verifyClick(token, url, sig)) {
    res.status(400).send(page('Link not valid', '<h1>This link is not valid</h1><p>The link may have been altered.</p>'));
    return;
  }
  try {
    const recipient = await BroadcastModel.findRecipientByToken(token);
    if (recipient) await BroadcastModel.recordClick(recipient, url);
  } catch (err: any) {
    pubLogger.warn('Click tracking failed', { error: err?.message });
  }
  res.set('Cache-Control', 'no-store');
  res.redirect(302, url);
});

router.get('/u/:token', async (req: Request, res: Response) => {
  const recipient = await BroadcastModel.findRecipientByToken(String(req.params.token || '')).catch(() => null);
  res.set('Cache-Control', 'no-store');
  if (!recipient) {
    res.status(404).send(page('Unsubscribe', '<h1>Link expired</h1><p>This unsubscribe link is not valid.</p>'));
    return;
  }
  if (recipient.unsubscribed_at) {
    res.send(
      page(
        'Unsubscribed',
        `<h1>You are unsubscribed</h1><p>${escapeHtml(recipient.email)} no longer receives product updates and offers from ${escapeHtml(appConfig.appName)}.</p>
         <form method="POST" action="/e/u/${escapeHtml(recipient.token)}/resubscribe"><button type="submit" class="link">Subscribe to product updates again</button></form>
         ${allEmailsForm(recipient.token)}`
      )
    );
    return;
  }
  res.send(
    page(
      'Unsubscribe',
      `<h1>Unsubscribe from product updates?</h1>
       <p>${escapeHtml(recipient.email)} will stop receiving product news, offers and announcements from ${escapeHtml(appConfig.appName)}. Billing emails and maintenance notices are always sent.</p>
       <form method="POST" action="/e/u/${escapeHtml(recipient.token)}"><button type="submit">Unsubscribe</button></form>
       ${allEmailsForm(recipient.token)}`
    )
  );
});

router.post('/u/:token', async (req: Request, res: Response) => {
  const recipient = await BroadcastModel.findRecipientByToken(String(req.params.token || '')).catch(() => null);
  res.set('Cache-Control', 'no-store');
  if (!recipient) {
    res.status(404).send(page('Unsubscribe', '<h1>Link expired</h1><p>This unsubscribe link is not valid.</p>'));
    return;
  }
  await BroadcastModel.unsubscribe(recipient);
  // One-click unsubscribe from a mail client (RFC 8058) expects a plain 200.
  if (req.body && req.body['List-Unsubscribe'] === 'One-Click') {
    res.status(200).send('Unsubscribed');
    return;
  }
  res.send(
    page(
      'Unsubscribed',
      `<h1>You have been unsubscribed</h1><p>${escapeHtml(recipient.email)} will no longer receive product updates and offers.</p>
       <form method="POST" action="/e/u/${escapeHtml(recipient.token)}/resubscribe"><button type="submit" class="link">Unsubscribed by mistake? Subscribe again</button></form>
       ${allEmailsForm(recipient.token)}`
    )
  );
});

router.post('/u/:token/resubscribe', async (req: Request, res: Response) => {
  const recipient = await BroadcastModel.findRecipientByToken(String(req.params.token || '')).catch(() => null);
  res.set('Cache-Control', 'no-store');
  if (!recipient) {
    res.status(404).send(page('Subscribe', '<h1>Link expired</h1>'));
    return;
  }
  // An explicit "subscribe again" is consent: record it (this also lifts the opt-out).
  await EmailPreferencesService.subscribeToUpdates(recipient.email, { userId: recipient.user_id || null, source: 'LINK' });
  await BroadcastModel.clearRecipientUnsubscribe(recipient.id);
  res.send(page('Subscribed', `<h1>Welcome back</h1><p>${escapeHtml(recipient.email)} will receive product updates again. Every one of these emails has an unsubscribe link.</p>`));
});

router.post('/u/:token/all', async (req: Request, res: Response) => {
  const recipient = await BroadcastModel.findRecipientByToken(String(req.params.token || '')).catch(() => null);
  res.set('Cache-Control', 'no-store');
  if (!recipient) {
    res.status(404).send(page('Unsubscribe', '<h1>Link expired</h1><p>This unsubscribe link is not valid.</p>'));
    return;
  }
  await BroadcastModel.unsubscribe(recipient);
  await EmailPreferencesService.setAll(recipient.email, false);
  res.send(page('Unsubscribed', allDoneBody(recipient.email)));
});

function allDoneBody(email: string): string {
  return `<h1>You have been unsubscribed from optional emails</h1>
    <p>${escapeHtml(email)} will no longer receive product updates or project invitations from ${escapeHtml(appConfig.appName)}.</p>
    <p class="small">Billing emails and maintenance notices are always sent.</p>`;
}

// ── Email preferences (every non-broadcast email links here) ──────────

const ACTIONS: PreferenceAction[] = ['stream', 'all', 'resubscribe-stream', 'resubscribe-all', 'subscribe-updates', 'unsubscribe-updates'];

router.get('/p/:token', async (req: Request, res: Response) => {
  res.set('Cache-Control', 'no-store');
  const data = readPreferenceToken(String(req.params.token || ''));
  if (!data) {
    res.status(404).send(page('Email preferences', '<h1>This link is not valid</h1><p>The link may be incomplete. Use the link in your most recent email.</p>'));
    return;
  }
  try {
    const [status, orgName] = await Promise.all([
      EmailPreferencesService.status(data.email),
      data.tenantId ? EmailPreferencesService.tenantName(data.tenantId) : Promise.resolve(null),
    ]);
    const app = escapeHtml(appConfig.appName);
    const token = escapeHtml(String(req.params.token));
    const orgLabel = escapeHtml(orgName || 'this organization');
    const updatesOn = !status.all && !status.platformUpdates;
    const done = String(req.query.done || '');
    const doneMsg: Record<string, string> = {
      stream: data.stream === 'PROJECT_INVITES' ? 'Done. You will no longer receive project invitations.' : 'Done. You will no longer receive product updates.',
      all: 'Done. You will no longer receive optional emails. Billing emails and maintenance notices are still sent.',
      'resubscribe-stream': 'Done. You will receive project invitations again.',
      'resubscribe-all': 'Done. Optional emails are switched back on.',
      'subscribe-updates': 'Thanks. You are now subscribed to product updates. Every one of these emails has an unsubscribe link.',
      'unsubscribe-updates': 'Done. You will no longer receive product updates.',
    };
    const form = (action: PreferenceAction, label: string, cls = '') =>
      `<form method="POST" action="/e/p/${token}"><input type="hidden" name="action" value="${action}"><button type="submit"${cls ? ` class="${cls}"` : ''}>${label}</button></form>`;
    const updatesBlock = updatesOn
      ? `<p>You receive product updates from ${app}: product news, offers, announcements and service notices.</p>${form('unsubscribe-updates', 'Unsubscribe from product updates')}`
      : `<p>Get product updates from ${app}: product news, offers, announcements and service notices. You can unsubscribe at any time.</p>${form('subscribe-updates', 'Subscribe to product updates')}`;

    let body = `${doneMsg[done] ? `<p class="done" role="status">${doneMsg[done]}</p>` : ''}<h1>Email preferences</h1><p class="small">${escapeHtml(data.email)}</p>`;
    if (data.stream === 'ORG') {
      // Links in invoices sent before billing emails became mandatory.
      body += `<p>Invoices, receipts and payment reminders from ${orgLabel} are billing emails, so they are always sent. If you no longer do business with ${orgLabel}, contact them directly.</p>`;
    } else if (data.stream === 'ACCOUNT') {
      body += `<p>Billing emails (subscription reminders, renewal invoices and payment confirmations) are always sent, so your subscription never lapses without warning. Maintenance notices are always sent too.</p><hr>${updatesBlock}`;
    } else if (data.stream === 'PLATFORM_UPDATES') {
      body += updatesBlock;
      body += `<hr><p class="small">Billing emails and maintenance notices are always sent.</p>`;
    } else {
      // Project invitations
      const invitesOff = status.all || status.projectInvites;
      body += invitesOff
        ? `<p>You no longer receive project invitations.</p>${status.all ? form('resubscribe-all', 'Receive optional emails again', 'link') : form('resubscribe-stream', 'Receive project invitations again', 'link')}`
        : `<p>Stop receiving project invitations? ${escapeHtml(STREAM_INFO.PROJECT_INVITES.description)}</p>${form('stream', 'Unsubscribe from project invitations')}`;
      if (!status.all) {
        body += `<hr><p class="small">Or stop all optional emails from ${app}. Billing emails and maintenance notices are always sent.</p>${form('all', 'Unsubscribe from all optional emails', 'secondary')}`;
      }
    }
    res.send(page('Email preferences', body));
  } catch (err: any) {
    pubLogger.error('Email preference page failed', { error: err?.message });
    res.status(500).send(page('Email preferences', '<h1>Something went wrong</h1><p>Please try again in a few minutes.</p>'));
  }
});

router.post('/p/:token', async (req: Request, res: Response) => {
  res.set('Cache-Control', 'no-store');
  const data = readPreferenceToken(String(req.params.token || ''));
  if (!data) {
    res.status(404).send(page('Email preferences', '<h1>This link is not valid</h1>'));
    return;
  }
  // One-click unsubscribe from a mail app (RFC 8058) posts List-Unsubscribe=One-Click.
  const oneClick = req.body && req.body['List-Unsubscribe'] === 'One-Click';
  const requested = String((req.body && req.body.action) || '') as PreferenceAction;
  const action: PreferenceAction = oneClick ? 'stream' : ACTIONS.includes(requested) ? requested : 'stream';
  try {
    await EmailPreferencesService.apply(data, action);
  } catch (err: any) {
    pubLogger.error('Email preference change failed', { error: err?.message, action });
    res.status(500).send(page('Email preferences', '<h1>Something went wrong</h1><p>Your choice was not saved. Please try again.</p>'));
    return;
  }
  if (oneClick) {
    res.status(200).send('Unsubscribed');
    return;
  }
  res.redirect(303, `/e/p/${encodeURIComponent(String(req.params.token))}?done=${action}`);
});

export default router;
