// ══════════════════════════════════════════════════════════════════════
// Public Email Broadcast Endpoints (no login)
//  GET  /e/o/:token.gif     open-tracking pixel
//  GET  /e/c/:token?u=&s=   signed click redirect (no open redirect: HMAC per URL)
//  GET  /e/u/:token         unsubscribe confirmation page
//  POST /e/u/:token         unsubscribe (also RFC 8058 one-click from mail apps)
//  POST /e/u/:token/resubscribe
// ══════════════════════════════════════════════════════════════════════

import { Router, Request, Response } from 'express';
import appConfig from '../config/app';
import { BroadcastModel } from '../models/broadcast.model';
import { verifyClick } from '../services/broadcast.service';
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
a{color:#4f46e5}
</style></head><body><div class="box">${body}</div></body></html>`;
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
        `<h1>You are unsubscribed</h1><p>${escapeHtml(recipient.email)} no longer receives platform updates and offers from ${escapeHtml(appConfig.appName)}.</p>
         <form method="POST" action="/e/u/${escapeHtml(recipient.token)}/resubscribe"><button type="submit" class="link">Subscribe again</button></form>`
      )
    );
    return;
  }
  res.send(
    page(
      'Unsubscribe',
      `<h1>Unsubscribe from platform updates?</h1>
       <p>${escapeHtml(recipient.email)} will stop receiving product news, offers and announcements from ${escapeHtml(appConfig.appName)}. Account and billing emails are not affected.</p>
       <form method="POST" action="/e/u/${escapeHtml(recipient.token)}"><button type="submit">Unsubscribe</button></form>`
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
      `<h1>You have been unsubscribed</h1><p>${escapeHtml(recipient.email)} will no longer receive platform updates and offers.</p>
       <form method="POST" action="/e/u/${escapeHtml(recipient.token)}/resubscribe"><button type="submit" class="link">Unsubscribed by mistake? Subscribe again</button></form>`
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
  await BroadcastModel.resubscribe(recipient.email);
  await BroadcastModel.clearRecipientUnsubscribe(recipient.id);
  res.send(page('Subscribed', `<h1>Welcome back</h1><p>${escapeHtml(recipient.email)} will receive platform updates again.</p>`));
});

export default router;
