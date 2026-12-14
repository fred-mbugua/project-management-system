#!/usr/bin/env node
// ══════════════════════════════════════════════════════════════════════
// Cloudflare edge rate limiting for PM & ERP SaaS
// Stops floods at Cloudflare's edge, before they reach the server.
// Uses the Rulesets API (phase http_ratelimit). Rules this script manages
// are tagged "[pm-erp]"; any other rate-limit rules in the zone are kept.
//
//   CLOUDFLARE_API_TOKEN=... node deploy/cloudflare/apply-rate-limits.js \
//       --zone freestylecodetechnologies.com [--plan free|pro|business] [--apply]
//
// Without --apply it only prints what it would change (dry run).
// API token permissions needed: Zone > Zone Rulesets > Edit, Zone > Zone > Read
// (scoped to this one zone).
// ══════════════════════════════════════════════════════════════════════

'use strict';

const API = (process.env.CLOUDFLARE_API_BASE || 'https://api.cloudflare.com/client/v4').replace(/\/$/, '');
const TAG = '[pm-erp]';
const APP_HOST = process.env.PMERP_HOST || 'projects.freestylecodetechnologies.com';

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  if (i === -1) return fallback;
  const v = process.argv[i + 1];
  return v && !v.startsWith('--') ? v : true;
}

const plan = String(arg('plan', 'free')).toLowerCase();
const apply = Boolean(arg('apply', false));
const zoneArg = arg('zone', process.env.CLOUDFLARE_ZONE_ID || '');
const token = process.env.CLOUDFLARE_API_TOKEN || '';

// Webhooks (M-Pesa, Paystack, WhatsApp) live under /api/ and must never be blocked.
const NOT_WEBHOOK = 'not starts_with(http.request.uri.path, "/api/") and http.request.uri.path ne "/subscription/mpesa-callback"';
const HOST = `http.host eq "${APP_HOST}"`;

/**
 * Plan presets. Cloudflare limits periods, timeouts, rule counts and expression
 * fields per plan; the Free plan allows a single rule with 10 s period and timeout.
 */
function desiredRules() {
  const flood = {
    description: `${TAG} Flood guard: requests per visitor`,
    expression: `(${HOST} and ${NOT_WEBHOOK})`,
    action: 'block',
    enabled: true,
    ratelimit: {
      characteristics: ['cf.colo.id', 'ip.src'],
      period: 10,
      requests_per_period: 150,
      mitigation_timeout: 10,
    },
  };
  if (plan === 'free') {
    // Free plan expressions only support the URI path field.
    flood.expression =
      '(not (http.request.uri.path contains "/api/") and http.request.uri.path ne "/subscription/mpesa-callback")';
    return [flood];
  }
  const auth = {
    description: `${TAG} Sign-in / sign-up submissions per visitor`,
    expression: `(${HOST} and http.request.method eq "POST" and http.request.uri.path in {"/auth/login" "/auth/register"})`,
    action: plan === 'business' ? 'managed_challenge' : 'block',
    enabled: true,
    ratelimit: {
      characteristics: ['cf.colo.id', 'ip.src'],
      period: 60,
      requests_per_period: 15,
      mitigation_timeout: plan === 'business' ? 600 : 60,
    },
  };
  return [auth, flood];
}

async function cf(method, path, body) {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, json };
}

function fail(msg, details) {
  console.error(`✗ ${msg}`);
  if (details) console.error(JSON.stringify(details, null, 2));
  process.exit(1);
}

/** Keep only the fields the API accepts back when re-sending an existing rule. */
function cleanExisting(rule) {
  const keep = ['id', 'ref', 'description', 'expression', 'action', 'action_parameters', 'enabled', 'ratelimit', 'logging'];
  return Object.fromEntries(Object.entries(rule).filter(([k]) => keep.includes(k)));
}

(async () => {
  if (!token) fail('Set CLOUDFLARE_API_TOKEN (Zone Rulesets: Edit, Zone: Read for this zone).');
  if (!zoneArg) fail('Pass --zone <domain or zone id> (or set CLOUDFLARE_ZONE_ID).');
  if (!['free', 'pro', 'business'].includes(plan)) fail('--plan must be free, pro or business.');

  let zoneId = String(zoneArg);
  if (!/^[0-9a-f]{32}$/i.test(zoneId)) {
    const z = await cf('GET', `/zones?name=${encodeURIComponent(zoneId)}`);
    if (!z.json.success || !z.json.result?.length) fail(`Zone "${zoneId}" not found for this token.`, z.json.errors);
    zoneId = z.json.result[0].id;
  }

  const entry = `/zones/${zoneId}/rulesets/phases/http_ratelimit/entrypoint`;
  const current = await cf('GET', entry);
  if (current.status !== 200 && current.status !== 404) fail('Could not read current rate limiting rules.', current.json.errors);
  const existing = current.status === 200 ? current.json.result?.rules || [] : [];
  const foreign = existing.filter((r) => !String(r.description || '').startsWith(TAG));
  const ours = existing.filter((r) => String(r.description || '').startsWith(TAG));

  const desired = desiredRules().map((rule) => {
    const prior = ours.find((r) => r.description === rule.description);
    return prior ? { ...rule, id: prior.id } : rule;
  });
  const rules = [...foreign.map(cleanExisting), ...desired];

  console.log(`Zone ${zoneId}, plan preset "${plan}"`);
  console.log(`Kept (not managed by this script): ${foreign.length}`);
  for (const r of foreign) console.log(`  = ${r.description || r.id}`);
  for (const r of desired) {
    const rl = r.ratelimit;
    console.log(`  ${r.id ? '~ update' : '+ create'}: ${r.description}`);
    console.log(`      ${rl.requests_per_period} req / ${rl.period}s per IP → ${r.action} for ${rl.mitigation_timeout}s`);
    console.log(`      when ${r.expression}`);
  }
  const removed = ours.filter((r) => !desired.some((d) => d.description === r.description));
  for (const r of removed) console.log(`  - remove: ${r.description}`);
  if (plan === 'free' && rules.length > 1) {
    fail('The Free plan allows one rate limiting rule, and this zone already has another. Remove it or use --plan pro.');
  }

  if (!apply) {
    console.log('\nDry run only. Re-run with --apply to write these rules.');
    return;
  }

  const put = await cf('PUT', entry, { rules });
  if (!put.json.success) {
    fail('Cloudflare rejected the rules (your plan may not allow these settings; try another --plan preset).', put.json.errors);
  }
  console.log(`\n✓ Applied. ${put.json.result.rules.length} rate limiting rule(s) active in this zone.`);
  console.log('  Review them under Security > WAF > Rate limiting rules.');
})().catch((err) => fail(err.message));
