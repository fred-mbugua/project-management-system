# Scaling & edge protection

Three layers, each installed independently. Run them from the project root on the server.

| Layer | What it does | Install |
|---|---|---|
| Cloudflare rate limiting | Blocks floods at Cloudflare's edge, before they reach the server | `deploy/cloudflare/apply-rate-limits.js` |
| nginx | Restores the real visitor IP behind Cloudflare; per-visitor limits on the origin | `sudo bash deploy/nginx/apply-nginx.sh` |
| PgBouncer | Lets many app processes share a small, fixed number of PostgreSQL connections | `sudo bash deploy/pgbouncer/setup-pgbouncer.sh` |

The app adds its own limits on top: login per account, registration, payment prompts, outbound messages (`src/middleware/rateLimit.ts`).

## 1. nginx (do this first)

```bash
sudo bash deploy/nginx/apply-nginx.sh
```

Backs up the live files, validates with `nginx -t`, reloads without downtime, and rolls back automatically if validation fails.

- Visitors: 20 requests/s sustained, bursts up to 60 (a page load is about 30 requests).
- Sign-in and sign-up submissions: 20 per minute per visitor.
- At most 60 open connections per visitor.
- Webhooks (`/api/`, `/subscription/mpesa-callback`) are never limited.

Over-limit requests get HTTP 429. To check: `grep ' 429 ' /var/log/nginx/projects-access.log | tail`

## 2. Cloudflare

1. In Cloudflare, go to **My Profile > API Tokens > Create Token > Custom**. Give it these permissions, limited to this zone only:
   - **Zone > Zone Rulesets > Edit**
   - **Zone > Zone > Read**
2. Dry run (changes nothing; pick the preset that matches your Cloudflare plan):
   ```bash
   CLOUDFLARE_API_TOKEN=... node deploy/cloudflare/apply-rate-limits.js --zone freestylecodetechnologies.com --plan free
   ```
3. Re-run with `--apply`.

Rules this script creates are tagged `[pm-erp]`. Other rate-limiting rules in the zone are kept.

- **Free plan:** one rule, 150 requests per 10 s per visitor; webhooks are excluded.
- **Pro / Business:** adds a separate rule for sign-in and sign-up submissions.

If Cloudflare rejects a setting your plan doesn't allow, the error is printed and nothing changes.

**Recommended:** make the server accept HTTPS only from Cloudflare, so attackers can't go around Cloudflare by using the server's IP directly. Do this with a firewall allow-list of https://www.cloudflare.com/ips/ on port 443. Check first that the other sites on this server are also behind Cloudflare.

## 3. PgBouncer

```bash
sudo bash deploy/pgbouncer/setup-pgbouncer.sh          # databaseadmin / pm_erp_saas
```

Then switch the app over:

1. In `.env.production`, change the port in `DATABASE_URL` from `:5432` to `:6432`.
   - Leave `DATABASE_DIRECT_URL` on `:5432`: the worker's instant job wake-up (LISTEN) needs a direct connection.
   - Optionally set `WEB_DB_POOL_MAX=40`.
2. Reload the app:
   ```bash
   pm2 reload ecosystem.config.js --env production
   ```

To roll back, change the port back to 5432 and reload.

PgBouncer runs in transaction pooling mode and is capped at 60 PostgreSQL connections for this database. PostgreSQL's `max_connections` is 100, shared with the other apps on this server. If you change the `databaseadmin` password, re-run the setup script.
