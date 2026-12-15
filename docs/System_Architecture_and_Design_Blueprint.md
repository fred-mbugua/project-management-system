# System Architecture, Backend & Design System Blueprint

## 1. Executive Overview & Reusable Architectural Philosophy

This blueprint codifies the complete **system design architecture, backend architecture, technology stack, security posture, third-party API integration patterns, software design patterns, and visual design system** pioneered in **PM & ERP SaaS (`pm-erp-saas` v1.0.0)** by **Free Style Code Technologies**. It is written specifically as a **reusable architectural and UI specification** so engineering teams can replicate this exact foundation across new multi-tenant SaaS products, enterprise web portals, and internal ERP applications without reinventing core infrastructure or visual craft.

### 1.1 Six Core Architectural Principles

- **Modular Monolith First**: Deliver high development velocity and transactional consistency inside a single strongly typed Node.js + TypeScript codebase split cleanly into web (`dist/app.js`) and worker (`dist/worker.js`) processes, avoiding premature microservice complexity.
- **Zero-Redis PostgreSQL Data Spine**: Consolidate relational application data, HTTP sessions (`user_sessions`), durable background job queues (`background_jobs`), distributed cron deduplication (`scheduled_job_runs`), and cluster-wide rate limiting (`rate_limit_buckets`) into PostgreSQL. Operations stay simple with one database to back up, monitor, and pool.
- **Automated Architectural Governance**: Enforce structural boundaries -- including a strict Models-Only SQL boundary, zero inline JavaScript/CSS in templates, and fail-closed production asset obfuscation -- inside the automated Jest test suite (`tests/architectureAndAssets.test.ts`).
- **Defense in Depth at Every Boundary**: Stack six independent security layers spanning Cloudflare Edge, hardened Nginx, Express Helmet CSP + tokenless Fetch Metadata CSRF, hardened PostgreSQL sessions + RBAC + multi-tenant scoping, AES-256-GCM envelope encryption + SSRF guards + offline PDF sandboxing, and parameterized SQL.
- **Graceful Dual-Engine Fallbacks**: Ensure critical subsystems never bring down the application when optional infrastructure is absent: Cloudflare R2 falls back cleanly to local disk (`public/uploads/`), Headless Chrome PDF rendering falls back to template-faithful `pdfkit`, and PostgreSQL `LISTEN/NOTIFY` falls back to timed polling.
- **Paper-and-Ink Visual Restraint**: Build calm, high-contrast enterprise interfaces using warm stone neutrals, a single WCAG AA Brand Orange accent (`#C85206` light / `#B4581F` dark), desaturated semantic status tones, flat hairline-bordered surfaces (shadows reserved for floating layers), strict sentence case, and tabular numeric alignment.

### 1.2 Reference Codebase Inventory

Every specification in this document is derived directly from the verified production architecture:

| Layer / Surface | Count | Canonical Location | Primary Responsibility |
|---|---:|---|---|
| Express Route Modules | 23 | `src/routes/` | HTTP URL routing, middleware binding, Zod validation, upload verification |
| Middleware Modules | 10 | `src/middleware/` | Auth, RBAC, tenant isolation, CSRF, rate limits, magic-byte uploads, SEO |
| Thin Controllers | 27 | `src/controllers/` | Request parsing, service delegation, EJS/JSON/stream output |
| Domain Services | 52 | `src/services/` | Business logic, assets, costing, payment/tax/messaging adapters, PDF engine |
| SQL Model Gateways | 33 | `src/models/` | Exclusive parameterized PostgreSQL queries & transactions |
| Shared Utilities | 23 | `src/utils/` | AES-256-GCM crypto, magic-byte fileSignature, spreadsheetImport, tax, ICS |
| Database Tables | 60 | `src/models/schema.sql` + migrations | 21 core tables + 39 incremental tables (1 `UNLOGGED`, 1 PG auto-link trigger) |
| Migration Scripts | 29 | `src/scripts/migrate_*.ts` | Idempotent `CREATE/ALTER IF NOT EXISTS` PostgreSQL schema ops |
| Worker Queues & Crons | 6 / 10 | `src/queue/`, `src/workers/` | Bounded async job processing and deduplicated scheduling |
| EJS Views & Layouts | 97 | `src/views/` | 3 layouts (`main`, `auth`, `public`), partials, and page views |
| CSS Stylesheets | 16 | `public/css/` | Core tokens, components, modules, marketing, and `design-system.css` |
| Client JS Modules | 46 | `public/js/` + `public/sw.js` | Zero-framework progressive JS, SVG charts, lightbox, PWA service worker |
| Product Screenshots | 15 | `public/images/screenshots/` | 14 real WebP app screenshots + `og-preview.png` via headless Chrome script |
| Automated Test Suites | 21 | `tests/` | Architecture boundaries, file signatures, imports, security, billing, tax |

> **NOTE:** When starting a new application from this blueprint, keep the exact folder taxonomy (`config`, `routes`, `middleware`, `controllers`, `services`, `models`, `queue`, `workers`, `utils`, `views`, `public`, `deploy`) and copy `tests/architectureAndAssets.test.ts` on day one so architectural drift is caught automatically in CI.

---

## 2. System Design & Production Infrastructure Architecture

The production deployment uses a **three-layer perimeter and scaling topology** designed to run efficiently on a single Linux VPS while scaling smoothly to multiple application nodes behind a load balancer.

<!-- DIAGRAM:diagram_system_topology|Figure 1: Production deployment topology, process isolation (PM2 cluster + worker fork), PgBouncer pooling, and PostgreSQL single data spine. -->

### 2.1 Edge & Reverse Proxy Layer (Cloudflare + Nginx)

- **Cloudflare Edge**: Terminates external TLS, provides DDoS mitigation, injects the `CF-IPCountry` geolocation header (used for automatic regional pricing display currency), and executes zone-level rate limiting managed declaratively via `deploy/cloudflare/apply-rate-limits.js` (Free plan: 150 requests / 10 seconds per visitor; Pro/Business adds dedicated 15/min auth throttling; webhooks under `/api/` and `/subscription/mpesa-callback` are explicitly exempt).
- **Origin Firewall Recommendation**: Restrict origin TCP port 443 to Cloudflare IP ranges (`https://www.cloudflare.com/ips/`) so attackers cannot bypass edge protections via the server's raw IP address.
- **Nginx Reverse Proxy (`deploy/nginx/`)**:
  - Enforces HTTPS (`HTTP/2`, `TLSv1.2 TLSv1.3`, `ssl_ciphers HIGH:!aNULL:!MD5`, `server_tokens off`) with permanent `301` redirect from port 80.
  - Restores real visitor IPs behind Cloudflare via `pmerp-cloudflare-realip.conf` so access logs, Nginx rate-limit zones, and Express `req.ip` (with `app.set('trust proxy', 1)`) all see the authentic client IP.
  - Maintains a pooled upstream (`keepalive 64`, `proxy_http_version 1.1`, empty `Connection` header, `proxy_read_timeout 120s`, `client_max_body_size 50M`).
  - Applies origin rate-limit zones (`20 req/s` with `burst=60 nodelay` for general traffic, `20 req/min` with `burst=10 nodelay` for `/auth/login` and `/auth/register`, max `60` concurrent connections per IP, HTTP `429` status) while leaving webhook endpoints (`/api/`, `/subscription/mpesa-callback`) completely unthrottled.

### 2.2 Process Topology & Graceful Lifecycle (PM2)

Production workloads are orchestrated by `ecosystem.config.js` into two isolated process groups reading secrets exclusively from a git-ignored `chmod 600` `.env.production` file:

| PM2 App Name | Entry Script | Exec Mode | Instances | Memory Cap | DB Pool (`DB_POOL_MAX`) | Purpose |
|---|---|---|---|---|---|---|
| `pm-erp-saas` | `./dist/app.js` | `cluster` | `WEB_INSTANCES` (default `2`) | `1G` | `WEB_DB_POOL_MAX` (`15`) | Express 5 HTTP requests, SSR views, JSON APIs, webhooks (`START_EMBEDDED_WORKER=false`) |
| `pm-erp-worker` | `./dist/worker.js` | `fork` | `WORKER_INSTANCES` (default `1`) | `1536M` | `WORKER_DB_POOL_MAX` (`10`) | 6 background job queues, 10 cron jobs, headless Chrome PDF rendering |

- **Zero-Downtime Deploys**: Run `npm ci && npm run db:migrate && npm run build && pm2 reload ecosystem.config.js --env production`.
- **Dual Execution Mode for Local Development**: When `START_EMBEDDED_WORKER !== 'false'` (the development default), `src/app.ts` lazily imports and runs the background worker inside the web process so developers need only one command (`npm run dev`). In production, PM2 sets `START_EMBEDDED_WORKER=false` on web instances so heavy PDF generation and slow provider HTTP calls never block web workers.
- **Graceful Shutdown (`30s` `kill_timeout`)**: On `SIGTERM` or `SIGINT`, the web server stops accepting new connections (`server.close()`), flushes buffered analytics events (`flushAnalyticsBuffer()`), drains embedded workers if active, closes the `pg` pool (`pool.end()`), and exits cleanly with a 30-second forced fallback timer. The standalone worker stops its cron scheduler, waits up to 25 seconds for in-flight jobs to settle, closes its dedicated `LISTEN` client, and closes the database pool.

### 2.3 Database Connection Pooling (PgBouncer + Dual URL Strategy)

To allow horizontal scaling of PM2 cluster workers without exhausting PostgreSQL's `max_connections` (typically `100` on shared servers), the infrastructure places **PgBouncer** (`deploy/pgbouncer/pgbouncer.ini`) in front of PostgreSQL:

| Parameter | Production Value | Architectural Rationale |
|---|---|---|
| `listen_addr` / `listen_port` | `127.0.0.1:6432` | Local loopback proxy for all pooled queries (`DATABASE_URL`) |
| `pool_mode` | `transaction` | App holds no session-level temp state across transactions |
| `auth_type` | `scram-sha-256` | Modern salted challenge-response authentication |
| `max_client_conn` | `2000` | Web and worker processes open connections cheaply |
| `default_pool_size` / `max_db_connections` | `40` / `60` | Caps real PostgreSQL backend connections cleanly below server limit |
| `max_prepared_statements` | `200` | Enables protocol-level prepared statements in PgBouncer >= 1.21 |
| `DATABASE_DIRECT_URL` | `127.0.0.1:5432` | Mandatory direct bypass for the worker's persistent `LISTEN` session |

> **IMPORTANT:** PostgreSQL `LISTEN/NOTIFY` requires a persistent session connection that PgBouncer transaction pooling cannot maintain. Always keep `DATABASE_URL` pointed at PgBouncer (`:6432`) and `DATABASE_DIRECT_URL` pointed directly at PostgreSQL (`:5432`) for the worker's notification listener.

### 2.4 Object Storage & Dual-Engine Document Rendering

- **Cloudflare R2 + Local Fallback (`src/services/storage.service.ts`)**: Uses `@aws-sdk/client-s3` configured with `region: 'auto'` and `endpoint: https://<accountId>.r2.cloudflarestorage.com`. Database rows store only the bare storage key (e.g., `logos/173...-acme.png`) and never hardcode the CDN hostname; `resolveMediaUrl()` composes the active public domain at render time so migrating domains or buckets requires zero database rewrites. When R2 credentials are absent or unreachable, uploads automatically fall back to `public/uploads/<key>`.
- **Dual-Engine PDF Pipeline (`src/services/pdf.service.ts`)**: Primary rendering reuses a shared offline-locked Headless Chrome/Edge instance via `puppeteer-core` for pixel-accurate HTML/CSS documents (8 branded invoice/quotation templates + receipts + Gantt raster exports). If Chrome/Chromium is unavailable on the host, the service automatically falls back to a template-faithful native `pdfkit` renderer.

---

## 3. Complete Technology Stack Reference

### 3.1 Core Runtime & Backend Dependencies

| Category | Package / Tool | Version | Role & Reusable Standard |
|---|---|---|---|
| Runtime | Node.js (CommonJS) | 20+ / 24 LTS | Server runtime for Express web cluster and background worker |
| Language | TypeScript (`tsc`) | `^5.9.3` | Strict typing (`target: ES2022`, `strict: true`, path aliases `@config/*`..`@utils/*`) |
| Web Framework | `express` | `^5.2.1` | Core HTTP server with native async error propagation |
| View Engine | `ejs` + `express-ejs-layouts` | `^6.0.1` / `^2.5.1` | Server-side HTML rendering with script/style block extraction |
| Database Driver | `pg` (node-postgres) | `^8.13.1` | Native PostgreSQL connection pool and raw parameterized SQL |
| Sessions | `express-session` + `connect-pg-simple` | `^1.19.0` / `^10.0.0` | PostgreSQL-backed session store (`user_sessions`) |
| Security Headers | `helmet`, `cors`, `cookie-parser` | `^8.3.0` / `^2.8.6` / `^1.4.7` | Strict CSP, CORS origin binding, signed cookie parsing |
| Validation & Sanitization | `zod`, `sanitize-html` | `^4.6.5` / `^2.18.2` | Schema validation for body/query/params; HTML rich-text allow-list |
| Password Hashing | `bcryptjs` | `^3.0.3` | Cost-12 password hashing with timing-safe verification |
| Tokens & IDs | `jsonwebtoken`, `uuid` | `^9.0.3` / `^14.0.2` | Portal/API tokens and UUID v4 key generation |
| HTTP Client | `axios` | `^1.20.0` | Bounded-timeout external API calls (Daraja, Paystack, PayPal, eTIMS, SMS, Meta) |
| File Uploads | `multer` | `^2.4.0` | Memory-buffer multipart parsing (5 MB logos, 10–15 MB documents) |
| Object Storage | `@aws-sdk/client-s3` | `^3.1141.0` | Cloudflare R2 (or any S3-compatible bucket) object operations |
| Email & Push | `nodemailer`, `firebase-admin` | `^10.0.11` / `^13.10.0` | Pooled SMTP delivery and cross-platform FCM push notifications |
| Scheduling | `node-cron` | `^4.6.0` | Cron trigger engine feeding deduplicated PostgreSQL job slots |
| Document & Data Exports | `puppeteer-core`, `pdfkit`, `qrcode`, `xlsx` (SheetJS) | `^25.12` / `^0.20` / `^1.5` / `0.20.3` | Dual-engine PDF generation, eTIMS QR codes, hardened Excel/CSV imports & exports |
| Compression & Logging | `compression`, `morgan`, `connect-flash` | `^1.8.2` / `^1.12.1` / `^0.1.1` | Gzip/Brotli HTTP compression, dev logging, flash notifications |

### 3.2 Frontend, Build Pipeline & Quality Toolchain

| Category | Package / Tool | Version | Role & Reusable Standard |
|---|---|---|---|
| Frontend JS | Vanilla ES2018+ IIFE Modules | Zero framework | Progressive enhancement, zero bundle bloat, strict DOM safety |
| Datepicker | `flowbite-datepicker` | `2.0.0` | Self-hosted calendar picker paired with custom accessible timepicker |
| Fonts | Google Fonts (`IBM Plex Sans`, `IBM Plex Mono`) | Live CDN | Precision enterprise sans + tabular monospace pair |
| Icon Library | Iconscout Unicons Line | `v4.0.8` | Crisp line icons (`<i class="uil uil-..."></i>`) |
| Asset Bundler | `webpack` + `webpack-cli` | `^5.113.0` / `^7.3.1` | Discovers all `public/{js,css,vendor,sw.js}` assets automatically |
| CSS Optimization | `mini-css-extract-plugin`, `css-minimizer-webpack-plugin` | `^2.10.2` / `^8.0.0` | Extracts and strips comments/whitespace into `public/obfuscated/css/` |
| JS Obfuscation | `webpack-obfuscator`, `javascript-obfuscator` | `^3.6.1` / `^5.11.0` | Control-flow flattening, base64 string arrays, zero source maps |
| Automated Testing | `jest`, `ts-jest` | `^30.5.1` / `^29.4.12` | Unit, security, billing, and architectural invariant tests |
| Code Quality | `eslint`, `prettier`, `ts-node-dev` | `^10.10` / `^3.9` / `^2.0` | Linting, formatting, and hot-reload TypeScript development |
| Process & Edge Ops | PM2, Nginx, PgBouncer, Cloudflare | Production Linux | Zero-downtime reloads, connection pooling, multi-layer throttling |

---

## 4. Backend Architecture & Layered Code Organization

The backend follows a strict **unidirectional four-tier architecture** where each layer has a single, non-overlapping responsibility enforced by automated tests.

<!-- DIAGRAM:diagram_backend_layers|Figure 2: Backend request pipeline, strict Models-Only SQL boundary, and asynchronous PostgreSQL worker architecture. -->

### 4.1 Canonical Directory Blueprint

```text
src/
|-- app.ts                # Express 5 bootstrap, ordered global middleware, route mounts, graceful shutdown
|-- worker.ts             # Standalone worker process (JobRunner + Scheduler) & embedded start helper
|-- config/               # app.ts (typed env config), database.ts (pg.Pool + retries), securityChecks.ts
|-- routes/               # 23 Express routers binding middleware -> validation -> controller methods
|-- middleware/           # auth, rbac, tenant, requestOrigin (CSRF), rateLimit, validation, upload + verifyUpload, seo, errorHandler
|-- controllers/          # 27 thin HTTP adapters (parse request -> call service -> render view/JSON/stream)
|-- services/             # 52 domain services & 3rd-party provider adapters (zero SQL imports allowed)
|-- models/               # 33 SQL Table Data Gateways + schema.sql + types.ts (exclusive SQL boundary)
|-- queue/                # jobQueue.ts (PG queue engine) + jobTypes.ts (zero-service-import payload catalog)
|-- workers/              # jobRunner.ts (QueueLoop + LISTEN), scheduler.ts (10 crons), handlers.ts
|-- utils/                # 23 pure helpers: crypto, fileSignature, spreadsheetImport, expensePeriods, tax, currencies, staticAssets
|-- views/                # 97 EJS layouts (main, auth, public), partials/, pages/ (zero inline JS/CSS)
`-- scripts/              # migrate.ts, deployInit.ts, seed.ts, captureMarketingScreenshots.ts, 29 incremental migrations
```

### 4.2 Ordered Global Middleware Pipeline (`src/app.ts`)

Order matters critically for security and webhook integrity. Every new application cloned from this blueprint should preserve this exact execution sequence:

1. **Startup Security Checks** (`runSecurityConfigChecks()`): Validates `SESSION_SECRET`, `ENCRYPTION_KEY`, `APP_URL`, and default passwords before binding the listening port.
2. **Proxy Trust & View Engine**: `app.set('trust proxy', 1)`, EJS engine, `express-ejs-layouts` with `layout extractScripts` and `layout extractStyles` enabled.
3. **Helmet Security Headers**: Configures strict CSP, COOP (`same-origin-allow-popups`), CORP (`cross-origin`), and standard hardening headers.
4. **CORS & Compression**: `cors({ origin: appConfig.appUrl, credentials: true })` and `compression()`.
5. **Body Parsers with `rawBody` Preservation**: `express.json({ limit: '10mb', verify })` saves the raw `Buffer` on `req.rawBody` for cryptographic webhook HMAC validation (Paystack, Meta WhatsApp), followed by `express.urlencoded({ extended: true, limit: '10mb' })`.
6. **Cookie Parser & Tokenless CSRF Guard**: `cookieParser(sessionSecret)` followed immediately by `crossSiteRequestGuard` (Fetch Metadata `Sec-Fetch-Site` + `Origin` verification) before any state-changing route executes.
7. **Coarse Write Flood Guard**: In-memory per-IP write rate limiter (`240 writes/min`, bypassing `GET`/`HEAD`/`OPTIONS` and `/api/` webhooks).
8. **Geo Currency, SEO & Static Asset Routing**: `pricingCurrencyMiddleware`, `seoHeaders` (`X-Robots-Tag: noindex, nofollow` on 26 private path prefixes including `/assets`), and `registerStaticAssetMiddleware` (strict production obfuscated asset routing).
9. **PostgreSQL Session Store & Flash**: `express-session` backed by `connect-pg-simple` (`user_sessions` table, cookie `pmerp.sid`) plus `connect-flash`.
10. **Global Template Locals**: Injects flash arrays, `appName`, `currentPath`, `assetVersion`, currency/tax formatters, `humanize()` enum formatter, and default auth locals (`isAuthenticated = false`, `currentUser = null`).
11. **Maintenance Mode & Privacy Analytics**: `platformMaintenance` (injects banner state and returns HTTP `503` with `Retry-After` on write mutations during lockdowns for non-admins) and `analyticsTrackerMiddleware` (records page views asynchronously after response finishes).
12. **Public, Webhook & Protected Route Mounts**: Public marketing/docs/auth/portal routes and CSRF-exempt provider webhooks mount first, followed by protected routes guarded per-router by `requireAuth -> resolveTenant -> requireModuleAccess / requireRole -> validateBody`.
13. **Error Handling Terminators**: `notFoundHandler` (404) followed by `globalErrorHandler` (500/AppError).

### 4.3 Database Layer, Resilience & Migration Strategy (`src/config/database.ts`)

- **Models-Only SQL Boundary**: Only `src/models/*.model.ts`, `src/queue/jobQueue.ts`, `src/workers/scheduler.ts`, and `src/scripts/*` may import `src/config/database`. Controllers, services, middleware, routes, and utils are strictly prohibited from issuing SQL queries (enforced automatically by Jest).
- **Pooled Resilience & Safe Retry**: `pool` uses TCP keep-alive (`10s`), `30s` idle timeout, and `15s` connection timeout. `query()` automatically retries up to 2 times with exponential backoff (`300ms * 3^(attempt-1)`) ONLY on:
  - Pre-execution connection failures (`ECONNREFUSED`, `ETIMEDOUT`, `ENOTFOUND`, `57P03`, `08001`) for any query; or
  - Transient mid-flight disconnects (`ECONNRESET`, `EPIPE`, `57P01`, `57P02`, `08006`, `08003`) strictly for verified read-only `SELECT` statements (never mutating writes or `FOR UPDATE` locks).
- **Safe Transaction Wrapper (`withTransaction`)**: Acquires a client, runs `BEGIN`, executes the callback, and runs `COMMIT`. On error, it executes `ROLLBACK`, and if the connection itself dropped or `ROLLBACK` fails, it destroys and evicts the broken client (`client.release(true)`) so poisoned sockets never re-enter the pool.
- **Idempotent Incremental Migrations**: `src/models/schema.sql` establishes the 21 baseline tables, while 29 standalone TypeScript scripts (`src/scripts/migrate_*.ts`) run idempotently via `npm run db:migrate` using `CREATE TABLE IF NOT EXISTS`, `ADD COLUMN IF NOT EXISTS`, `CREATE INDEX IF NOT EXISTS`, and idempotent PostgreSQL triggers (such as `trg_clients_link_assets` for automatic pending client-asset reconciliation).

### 4.4 Multi-Tenant Context & Access Lifecycle (`src/middleware/tenant.ts`)

Every tenant-scoped entity includes a `tenant_id` foreign key and every model query filters explicitly by `tenant_id`. The `resolveTenant` middleware enforces four operational modes cleanly in one place:

- **Standard Tenant Mode**: Loads tenant branding, subscription state, and platform settings onto `req.tenant` and `res.locals.tenant`. Suspended tenants (`isActive = false`) have their sessions destroyed immediately.
- **Super Admin Impersonation Context**: Platform administrators bypass tenant scoping globally while supporting optional workspace inspection via `?tenantId=` or `session.activeTenantId`.
- **Guest / External Collaborator Mode**: Invited users without an organization `tenantId` are automatically routed to `/workspace` so they can interact exclusively with projects explicitly shared with them.
- **Pay-Per-Document & Read-Only Grace Modes**: Workspaces on Pay-Per-Document mode are restricted to billing/document modules (`invoices`, `quotations`, `clients`, `settings`), while expired or cancelled workspaces transition gracefully into view-only grace mode (blocking mutating requests with HTTP `402` for JSON or flash redirect to `/subscription/pay`).

### 4.5 Zero-Redis PostgreSQL Job Queue & Distributed Cron Scheduler

This subsystem eliminates Redis from the stack while delivering production-grade reliability, concurrency control, and horizontal multi-worker safety.

- **Queue Mechanics (`src/queue/jobQueue.ts`)**:
  - **Transactional Enqueue + Instant Wakeup**: `JobQueue.enqueue()` inserts into `background_jobs` (optionally inside the caller's `PoolClient` transaction) and calls `pg_notify('background_jobs', queue)` in the same SQL CTE. Workers wake immediately only after the transaction commits.
  - **Lock-Free Competing Consumers**: Workers claim batches with `ORDER BY priority DESC, run_at ASC LIMIT $2 FOR UPDATE SKIP LOCKED`, allowing N concurrent worker processes with zero lock contention.
  - **Deduplication**: A partial unique index on `dedupe_key WHERE dedupe_key IS NOT NULL AND status IN ('PENDING', 'RUNNING')` prevents duplicate concurrent jobs via `ON CONFLICT DO NOTHING`.
  - **Retries, Heartbeats & Stale Lock Recovery**: Running jobs renew `locked_at` every `30s`. A reaper runs every `60s` to reclaim jobs whose heartbeat is older than `120s` (dead worker recovery). Retriable failures reschedule with exponential backoff (`15s, 30s, 60s, 120s...` capped at `1h`, with `+-20%` random jitter). Single-attempt client messaging jobs (`receipt.auto`, `receipt.manual`, `invoice.reminder`) set `maxAttempts: 1` to guarantee clients are never double-messaged. Completed jobs are immediately deleted to keep the hot table compact; failed jobs are retained for 30 days and retryable from `/admin/queue`.
  - **Zero-Secret Payloads**: Job payloads (capped at 256 KB) store only record IDs (e.g., `{ inviteId }`, `{ messageId }`), never plaintext credentials, tokens, or invite secrets.

| Queue Name | Default Concurrency | Rate Limit Env | Assigned Job Types |
|---|---:|---|---|
| `email` | `5` | `QUEUE_EMAIL_RATE_PER_SEC` | `email.platform` (6 tries), `email.projectInvite` (6 tries) |
| `messaging` | `3` | `QUEUE_MESSAGING_RATE_PER_SEC` | `receipt.auto` (1), `receipt.manual` (1), `invoice.reminder` (1) -- modest concurrency for Chrome PDF rendering |
| `notifications` | `10` | -- | `notify.paymentReceived`, `notify.taskAssigned`, `notify.projectInvite`, `notify.projectProgress`, `notify.clientFeedback`, `notify.recurringInvoiceSent` (3 tries each) |
| `sms` | `5` | `QUEUE_SMS_RATE_PER_SEC` | `sms.send` (5 tries; ledger-backed idempotency) |
| `broadcast` | `1` | `QUEUE_BROADCAST_RATE_PER_SEC` | `broadcast.start` (3), `broadcast.sendBatch` (5) -- isolated so bulk mail never starves transactional mail |
| `scheduled` | `2` | -- | All 10 cron jobs (`cron.*`, 1–2 tries) |

- **Distributed Deduplicated Scheduler (`src/workers/scheduler.ts`)**: Each cron tick first attempts `INSERT INTO scheduled_job_runs (task, slot, claimed_by) ON CONFLICT (task, slot) DO NOTHING`. Only the winning worker enqueues the job with `dedupeKey: 'cron:<job>'`, guaranteeing at-most-once execution across clustered workers even during simultaneous restarts:

| Cron Job | Schedule | Boot Run | Responsibility |
|---|---|---|---|
| `cron.recurringBilling` | `5 0 * * *` | No | Generate due recurring maintenance retainer invoices (00:05 daily) |
| `cron.dueInvoiceReminders` | `30 8 * * *` | No | Automated due and overdue invoice reminders (08:30 daily) |
| `cron.subscriptionChecks` | `0 * * * *` | Yes | Subscription expiry reminders, auto-renewals & grace enforcement (hourly) |
| `cron.etimsQueue` | `*/5 * * * *` | No | Process queued KRA eTIMS OSCU invoice submissions (every 5 min) |
| `cron.deadlineReminders` | `15 * * * *` | No | Project and task deadline push/in-app alerts (hourly at :15) |
| `cron.notificationHousekeeping` | `40 3 * * *` | No | Purge old notifications and stale push device tokens (03:40 daily) |
| `cron.smsSweep` | `*/5 * * * *` | No | Re-queue stuck SMS rows & release stale billing reservations (every 5 min) |
| `cron.broadcasts` | `* * * * *` | Yes | Launch scheduled email broadcasts & resume stalled batches (every minute) |
| `cron.expensePlanAccrual` | `10 0 * * *` | Yes | Post completed periods of active `expense_plans` idempotently (00:10 daily, 2 tries) |
| `cron.queueHousekeeping` | `20 4 * * *` | No | Purge 30d failed jobs, 14d cron slots & expired rate buckets (04:20 daily) |

### 4.6 Error Handling, Diagnostics & Observability

- **Custom Operational Error (`AppError`)**: Carries HTTP `statusCode` and `isOperational` flag.
- **Unique Diagnostic Reference IDs**: `globalErrorHandler` stamps every error with `ERR-<base36-timestamp>-<random4>` and records it to both structured file/console logs (`src/utils/logger.ts`) and the persistent `error_logs` PostgreSQL table (inspectable in `/admin/error-logs`).
- **Dual Response Negotiation**: Automatically returns JSON `{ error, errorReference }` for `/api/*` or `Accept: application/json` clients, and renders branded EJS error pages (`pages/errors/404.ejs`, `403.ejs`, `error.ejs`) for browsers while stripping stack traces in production.

---

## 5. Software Design Patterns & Architectural Invariants

The following proven patterns form the reusable engineering grammar of this system:

| Pattern | Implementation in Codebase | Benefit for Future Applications |
|---|---|---|
| **Table Data Gateway (Repository)** | `src/models/*.model.ts` | Concentrates all SQL, column mapping, and `tenant_id` scoping in one auditable layer |
| **Thin Controller / Rich Service** | `src/controllers/` -> `src/services/` | Keeps HTTP concerns decoupled from domain logic so services can be called identically by routes, webhooks, and workers |
| **Strategy / Provider Adapter** | `src/services/sms/providers.ts` (6 gateways), `pdf.service.ts` (Chrome/PDFKit), `storage.service.ts` (R2/Local) | Uniform interface + `transient` vs `permanent` failure classification; add new providers without touching callers |
| **Transactional Outbox** | `JobQueue.enqueue(name, payload, { client })` + SMS ledger pre-write | Guarantees async notifications/emails are queued if and only if the database transaction commits |
| **Dual-Mode Credential Isolation** | Platform Settings vs Tenant Settings (SMTP, WhatsApp, SMS, M-Pesa) | Supports SaaS-managed metered quotas alongside enterprise Bring-Your-Own-Gateway accounts with zero secret cross-leakage |
| **Competing Consumers + Slot Lock** | `FOR UPDATE SKIP LOCKED` + `scheduled_job_runs (task, slot)` | Horizontal multi-worker scaling without Redis, RabbitMQ, or distributed lock servers |
| **Zero-Cycle Type Catalog** | `src/queue/jobTypes.ts` imports zero services | Prevents circular imports between business services that enqueue jobs and handlers that invoke services |
| **Automated Fitness Functions** | `tests/architectureAndAssets.test.ts` | CI fails immediately if any developer adds raw SQL outside `models/`, inline JS/CSS in `.ejs`, or broken asset links |
| **Progressive Enhancement + JSON Islands** | EJS SSR + `<script type="application/json">` + `data-*` hydration | Fast first-byte HTML, full SEO, zero hydration overhead, strict CSP compliance without SPA build complexity |
| **Strict DOM Safety** | `public/js/ui-components.js` uses `createElement` + `textContent` exclusively | Structurally eliminates client-side DOM XSS (`innerHTML` / `outerHTML` / `insertAdjacentHTML` banned) |
| **Two-Step Transactional Import** | `asset_imports` preview table + `POST /assets/import/:id/confirm` | Validates up to 5,000 rows safely with zero writes until user confirms, then commits atomically in one transaction |
| **DB Trigger Auto-Reconciliation** | `trg_clients_link_assets` on `clients` (`pm_norm_name`, `pm_norm_phone`) | Automatically links pending client equipment the moment a matching client is created or updated without coupling services |
| **Zero-PII Ephemeral Screenshot Pipeline** | `src/scripts/captureMarketingScreenshots.ts` | Boots a temporary `127.0.0.1` Express app rendering production EJS views with fictional demo data via headless Chrome to produce fresh WebP marketing visuals |

---

## 6. Security Architecture & Defense-in-Depth Controls

Security is engineered as six overlapping layers so a failure or misconfiguration in any single layer does not expose tenant data or credentials.

<!-- DIAGRAM:diagram_security_layers|Figure 3: Six-layer defense-in-depth security model from Cloudflare Edge through PostgreSQL persistence and Jest governance. -->

### 6.1 Content Security Policy & Browser Hardening (`src/app.ts`)

`helmet` enforces a strict Content Security Policy designed to neutralize XSS and script injection while permitting only verified payment, push, font, and icon origins:

| CSP Directive | Configured Sources | Security Purpose |
|---|---|---|
| `defaultSrc` | `'self'` | Deny all unspecified external origins by default |
| `scriptSrc` | `'self'`, `cdn.jsdelivr.net`, `*.paypal.com`, `*.paypalobjects.com`, `js.paystack.co`, `*.cloudflareinsights.com`, `www.gstatic.com` | **No `'unsafe-inline'`** and **no `'unsafe-eval'`**; blocks injected inline scripts |
| `scriptSrcAttr` | `'none'` | Completely blocks inline event handlers (`onclick`, `onload`, etc.) |
| `styleSrc` | `'self'`, `'unsafe-inline'`, `fonts.googleapis.com`, `unicons.iconscout.com`, `cdn.jsdelivr.net`, `*.paypal.com`, `*.paypalobjects.com` | Allows Google Fonts, Unicons, and third-party checkout widgets |
| `fontSrc` | `'self'`, `fonts.gstatic.com`, `unicons.iconscout.com` | Restricts webfont loading strictly to IBM Plex & Unicons |
| `imgSrc` | `'self'`, `data:`, `blob:`, `https:` | Supports R2 logos, QR data URLs, and file previews |
| `connectSrc` | `'self'`, PayPal APIs, Paystack APIs, Cloudflare Insights, `www.gstatic.com`, `fcm.googleapis.com`, `fcmregistrations.googleapis.com`, `firebaseinstallations.googleapis.com` | Restricts browser `fetch`/`XHR` destinations strictly to first-party + payment/FCM endpoints |
| `frameSrc` | `'self'`, PayPal & Paystack checkout origins | Permits payment iframes only from allow-listed gateways |
| `workerSrc` / `manifestSrc` | `'self'` | Restricts Service Worker and PWA manifest to first-party origin |

In addition, `src/middleware/seo.ts` injects `X-Robots-Tag: noindex, nofollow` on all 26 private path prefixes (`/dashboard`, `/admin`, `/projects`, `/clients`, `/invoices`, `/quotations`, `/expenses`, `/assets`, `/accounting`, `/team`, `/maintenance`, `/calendar`, `/settings`, `/profile`, `/subscription`, `/audit-logs`, `/notifications`, `/workspace`, `/invite`, `/pay`, `/e`, `/api`, `/uploads`, `/auth/google`, `/auth/logout`, `/health`).

### 6.2 Authentication, Sessions & OAuth 2.0 Hardening

- **Password Hashing (`src/services/auth.service.ts`)**: `bcryptjs` with **cost factor 12** (`bcrypt.hash(password, 12)`).
- **Account Enumeration Timing Equalization**: At module boot, a random `DUMMY_PASSWORD_HASH` (cost 12) is generated. When a login request references a non-existent email, the server still executes `await bcrypt.compare(password, DUMMY_PASSWORD_HASH)` so response latency matches valid accounts.
- **Session Fixation Mitigation (`src/controllers/AuthController.ts`)**: Every login, registration, and Google OAuth sign-in invokes `req.session.regenerate()` before writing `userId` and `role` to the session.
- **Session Cookie Hardening**: Stored in PostgreSQL (`user_sessions`), custom name `pmerp.sid`, `httpOnly: true`, `secure: NODE_ENV === 'production'`, `sameSite: 'lax'`, `resave: false`, `saveUninitialized: false`, configurable `SESSION_MAX_AGE` (default 24 hours).
- **Google OAuth 2.0 + PKCE (`S256`)**: Generates a 256-bit random `state` token and PKCE `code_verifier` (`S256` challenge) stored server-side in session with expiry, verified on callback via constant-time `crypto.timingSafeEqual()`.

### 6.3 Hierarchical RBAC & 11-Module Permissions (`src/middleware/rbac.ts`)

Access control combines **6 hierarchical roles** with **customizable per-user 11-module overrides** (`none`, `view`, `manage`) and **project scoping** (`ALL` vs `ASSIGNED`):

| Role | Hierarchy Weight | Default Scope | Core Access Summary |
|---|---:|---|---|
| `SUPER_ADMIN` | `100` | `ALL` | Platform-wide administration, tenants, plans, global gateways, broadcasts, error logs |
| `TENANT_OWNER` | `90` | `ALL` | Full `manage` across all 11 workspace modules, billing, settings, audit logs |
| `PROJECT_MANAGER` | `70` | `ALL` | `manage` projects, calendar, maintenance, quotations, expenses, team, clients; `view` invoices |
| `ACCOUNTANT` | `60` | `ALL` | `manage` quotations, invoices, expenses, accounting, clients; `view` projects, calendar, maintenance |
| `TEAM_MEMBER` | `30` | `ASSIGNED` | `view` assigned projects & calendar; `none` on financial/admin modules unless overridden |
| `CLIENT_PORTAL` | `10` | `ASSIGNED` | Shared workspace (`/workspace`) and assigned invoice visibility only |

The 11 granular permission keys are: `projects`, `calendar`, `maintenance`, `quotations`, `invoices`, `expenses`, `accounting`, `team`, `clients`, `settings`, and `audit_logs`. Route guards compose `requireAuth`, `resolveTenant`, `requireTenantContext`, `requireModuleAccess(mod, 'view' | 'manage')`, `requireRole(...)`, `requireMinRole(...)`, and `requireSuperAdmin`.

### 6.4 Tokenless CSRF Protection (`src/middleware/requestOrigin.ts`)

Instead of fragile hidden CSRF tokens in every form, `crossSiteRequestGuard` protects every state-changing request (`POST`, `PUT`, `PATCH`, `DELETE`) using modern browser security metadata:

- Safe methods (`GET`, `HEAD`, `OPTIONS`) and server-to-server webhooks (`/api/*`, `/subscription/mpesa-callback`) are exempt (webhooks authenticate via HMAC signatures or 192-bit secrets).
- Modern browsers send `Sec-Fetch-Site`: only `same-origin` and `none` are accepted automatically; `same-site` (sibling subdomain) is accepted only if `Origin` is listed in `APP_URL` or `TRUSTED_ORIGINS`.
- Legacy browsers without `Sec-Fetch-Site` must present an `Origin` header matching `APP_URL`, `TRUSTED_ORIGINS`, or the request's own host.
- Complements `SameSite=Lax` cookies and returns HTTP `403` (JSON or plain text) on violations.

### 6.5 Three-Tier Rate Limiting (`src/middleware/rateLimit.ts`)

| Limiter Name | Store | Window | Max Hits | Bucket Key | Target / Protection |
|---|---|---|---:|---|---|
| Cloudflare Edge | Edge | 10s | 150 | `cf.colo.id + ip.src` | Volumetric DDoS & scrape floods (webhooks exempt) |
| Nginx `pmerp_req` / `pmerp_auth` | Origin | 1s / 1m | 20/s / 20/m | Real Client IP | Origin flood + brute-force shield (burst 60 / 10) |
| `globalWrites` | Memory | 60s | 240 | Client IP | Per-instance state-changing request flood guard |
| `loginByIp` | PG (`UNLOGGED`) | 15m | 30 | SHA-256(IP) | Distributed credential stuffing from single IP |
| `loginByAccount` | PG (`UNLOGGED`) | 15m | 10 | SHA-256(email) | Password guessing against specific account (reset on success) |
| `register` | PG (`UNLOGGED`) | 60m | 10 | SHA-256(IP) | Automated tenant signup abuse |
| `paymentInitiation` | PG (`UNLOGGED`) | 10m | 15 | SHA-256(IP) | Prevents M-Pesa STK prompt-bombing on real phones |
| `outboundMessaging` | PG (`UNLOGGED`) | 60s | 30 | SHA-256(tenantId) | Throttles manual reminders/receipts/test messages |
| `fileImport` | PG (`UNLOGGED`) | 10m | 20 | SHA-256(tenantId) | Throttles untrusted spreadsheet uploads (`RATE_LIMIT_IMPORTS_PER_10MIN`) |
| `dataExport` | PG (`UNLOGGED`) | 10m | 40 | SHA-256(tenantId) | Throttles bulk table exports (`RATE_LIMIT_EXPORTS_PER_10MIN`) |

> **SECURITY:** All PostgreSQL rate-limit keys are SHA-256 hashed (`name:<40-hex>`) so raw emails and IPs are never stored in `rate_limit_buckets`. The limiter emits standard `RateLimit-Limit`, `RateLimit-Remaining`, and `Retry-After` headers and **fails open** on transient DB errors so a database hiccup never locks users out.

### 6.6 Envelope Encryption, Startup Checks & Sandbox Controls

- **AES-256-GCM Encryption at Rest (`src/utils/crypto.ts`)**:
  - Derives a 256-bit key via `SHA-256(ENCRYPTION_KEY)` (throws in production if `ENCRYPTION_KEY` is missing).
  - Generates a fresh cryptographically random 96-bit (12-byte) IV per encrypted value and stores the 128-bit (16-byte) GCM authentication tag in the envelope format:
    `enc:v1:<24-hex-iv>:<32-hex-authtag>:<hex-ciphertext>`
  - **Fail-Closed Decryption**: Returns `null` if the tag is tampered or the key mismatches. Protects all tenant and platform payment keys, SMTP passwords, WhatsApp access tokens/app secrets, SMS API keys, KRA eTIMS `cmcKey`, and Google Calendar OAuth tokens.
- **Startup Secret Verification (`src/config/securityChecks.ts`)**: Audits `SESSION_SECRET` (>= 32 chars), `ENCRYPTION_KEY` (>= 32 chars), `SUPER_ADMIN_PASSWORD`, and `APP_URL` (`https://` in production) against a block-list of published repository defaults. Setting `STRICT_SECURITY_CHECKS=true` refuses to boot on any finding.
- **Webhook Cryptographic Verification**:
  - Paystack: Verifies `x-paystack-signature` (HMAC-SHA512 over `req.rawBody`).
  - Meta WhatsApp: Dual authentication using a 192-bit URL token (`48` hex chars), constant-time SHA-256 + `timingSafeEqual` verify token check, strict `hub.challenge` regex validation, and `X-Hub-Signature-256` HMAC-SHA256 verification.
  - Safaricom C2B: Per-tenant and platform 192-bit opaque `:webhookToken` URLs.
- **SSRF Protection (`src/services/sms/providers.ts`)**: User-supplied custom HTTP SMS gateway URLs pass through `assertSafeGatewayUrl()`: enforces `https://` only, rejects embedded URL credentials, blocks `localhost`/`.local`/`.internal`, resolves DNS (`dns.lookup(..., { all: true })`), rejects any private/loopback/link-local/CGNAT/multicast IPv4 or IPv6 range (`10/8`, `127/8`, `169.254/16`, `172.16/12`, `192.168/16`, `100.64/10`, `224+`, `::1`, `fc/fd`, `fe80`), and executes requests with `maxRedirects: 0`.
- **Offline-Locked Headless Chrome PDF Sandbox (`src/services/pdf.service.ts`)**: Every PDF/Gantt export page runs `page.setJavaScriptEnabled(false)` and `page.setRequestInterception(true)`, allowing ONLY `data:` and `about:blank` URLs so untrusted document content can never execute scripts or trigger SSRF from inside Chromium.
- **Input Validation, Magic-Byte Upload Verification, Hardened Spreadsheet Parsing & Asset Obfuscation**:
  - Zod validates body/query/params (`src/middleware/validation.ts`); `sanitize-html` cleans rich payment instructions and WYSIWYG fields.
  - Multer parses uploads strictly into memory buffers (5 MB logos/spreadsheets, 10–15 MB documents) and hands every uploaded buffer to **`verifyUpload(profile, redirectTo)`** (`src/utils/fileSignature.ts`), which inspects actual leading magic bytes (`%PDF-`, PNG/JPEG/GIF/WebP, ZIP/OLE, SVG/UTF-8 text) against the file's claimed extension so spoofed MIME types or renamed executables are rejected before reaching storage or parsers.
  - **5-Layer Hardened Spreadsheet Import Reader (`src/utils/spreadsheetImport.ts`)**: Accepts only `.csv` and `.xlsx` (no macro-enabled `.xlsm` or legacy `.xls`), caps uploads at 5 MB and 5,000 rows, inspects XLSX ZIP central directories to block zip bombs (`> 60 MB` uncompressed or `> 199` entries or ZIP64) and macros (`vbaProject.bin`), parses values-only via SheetJS `0.20.3` (`cellFormula: false`, `bookVBA: false`), maps allow-listed headers into `Object.create(null)` objects (blocking `__proto__`/`constructor` prototype pollution), strips control chars (`<= 5,000` chars/cell), and round-trips CSV formula-injection guards safely.
  - Webpack emits obfuscated JS and minified CSS with zero source maps into `public/obfuscated/`, and `registerStaticAssetMiddleware` terminates misses with HTTP `404` so raw source files can never leak in production.

---

## 7. Third-Party API & External Service Integrations

All external integrations are encapsulated behind service adapters with bounded HTTP timeouts (`15s`–`25s`), strict secret encryption at rest, structured transient-vs-permanent error classification, and environment-selectable sandbox/production endpoints.

<!-- DIAGRAM:diagram_integrations_hub|Figure 4: Third-party API integration hub showing payment gateways, KRA eTIMS, multi-channel messaging, identity/calendar sync, and cloud storage. -->

### 7.1 Master Integration Registry

| Provider | Category | Auth / Verification | Sandbox / Production Endpoint | Storage & Isolation |
|---|---|---|---|---|
| **Safaricom M-Pesa Daraja** | Payments (KE) | OAuth Basic -> Bearer; Base64 STK Password; 192-bit C2B URL token | `sandbox.safaricom.co.ke` / `api.safaricom.co.ke` | Dual-scope: Platform SaaS (`platform_payment_settings`) vs Tenant (`tenants`), AES-256-GCM |
| **Paystack** | Card Billing & Vault | Bearer `sk_live_`/`sk_test_`; Webhook `x-paystack-signature` HMAC-SHA512 | `https://api.paystack.co` + `js.paystack.co` | PCI-safe tokenized `authorization_code` in `tenant_payment_cards` |
| **PayPal Business** | Global USD Billing | OAuth2 Client Credentials (cached token); JS SDK Checkout | `api-m.sandbox.paypal.com` / `api-m.paypal.com` | Platform billing credentials encrypted; Orders v2 Create & Capture |
| **KRA eTIMS OSCU** | Tax E-Invoicing (KE) | Headers `tin`, `bhfId`, `cmcKey` (acquired via device init) | `etims-api-sbx.kra.go.ke` / `etims-api.kra.go.ke` | Per-tenant OSCU config + encrypted `cmcKey`; async retry queue every 5m |
| **SMTP / Nodemailer** | Email & Broadcasts | SMTP Auth (STARTTLS 587 / TLS 465); pooled connections (`max: 3`) | Configurable host (`SMTP_HOST` or tenant custom) | Dual-mode Platform vs Tenant SMTP; RFC 8058 unsubscribe + `email_suppressions` |
| **Meta WhatsApp Cloud API** | Messaging | Bearer System User Token; `X-Hub-Signature-256` HMAC-SHA256 | `https://graph.facebook.com/v21.0/{phoneId}/messages` | Dual-mode Platform vs Tenant; allow-listed Graph version regex (`^v\d+\.\d+$`) |
| **Africa's Talking SMS** | Bulk SMS (Africa) | `apiKey` header + `username` | `api.sandbox.africastalking.com` / `api.africastalking.com` | Adapter in `src/services/sms/providers.ts`; balance verify supported |
| **Texin / TextSMS / Mobile Sasa** | Bulk SMS (Kenya) | API Key / Partner ID / Bearer Token | `sms.texin.co.ke`, `sms.textsms.co.ke`, `api.mobilesasa.com` | Uniform `ProviderSendResult` interface; encrypted secrets JSON |
| **Twilio Programmable SMS** | Global SMS | HTTP Basic (`AccountSID` + `AuthToken`) | `https://api.twilio.com/2010-04-01/Accounts/{sid}/Messages.json` | Supports `From` number or `MessagingServiceSid` |
| **Generic HTTP SMS** | Bring-Your-Own SMS | Bearer, Basic, Custom Header, or Body Key + SSRF Guard | Any public `https://` URL (`maxRedirects: 0`) | JSON body template (`{{to}}`, `{{message}}`, `{{sender}}`) |
| **Firebase Cloud Messaging** | Web/PWA/Mobile Push | Service Account (`firebase-admin`); Browser VAPID key (SDK `10.14.1`) | FCM Admin API + `gstatic.com/firebasejs/10.14.1/` | Data-only Web Push via `/sw.js`; auto-prunes dead/unregistered tokens |
| **Google OAuth 2.0 & OIDC** | SSO Authentication | Authorization Code + PKCE `S256` + 256-bit `state` | `accounts.google.com`, `oauth2.googleapis.com`, `openidconnect.googleapis.com` | One-click workspace registration & sign-in |
| **Google Calendar API** | Schedule Sync | OAuth 2.0 + PKCE (`calendar.events`, `userinfo.email`) | Google Calendar v3 + RFC 5545 `.ics` revocable feeds | Encrypted refresh/access tokens in `calendar_integrations`; deduplicated sync map |
| **Cloudflare R2** | Object Storage | AWS SigV4 (`@aws-sdk/client-s3`, `region: 'auto'`) | `https://{accountId}.r2.cloudflarestorage.com` | Bare object keys in DB; local `public/uploads/` fallback |
| **Cloudflare Rulesets API** | Edge Rate Limiting | Scoped API Token (`Zone Rulesets: Edit`, `Zone: Read`) | `https://api.cloudflare.com/client/v4` | Declarative `[pm-erp]` tagged rules via `deploy/cloudflare/apply-rate-limits.js` |

### 7.2 Reusable Integration Patterns Highlighted

- **Paystack Zero-PAN Tokenization**: Cards are never touched by the application server. Users either pay via Paystack Checkout or save a card via a small refundable verification hold (`KES 50` / `USD 1` / `GHS 2` / `ZAR 10`) that is automatically refunded (`POST /refund`) once the reusable `authorization_code` is captured. Subsequent renewals execute server-to-server via `/transaction/charge_authorization` with full attempt logging in `subscription_card_charge_attempts`.
- **KRA eTIMS OSCU Compliance Flow**: Device initialization (`/selectInitOsdcInfo`) exchanges TIN + Branch ID + Device Serial for an encrypted `cmcKey`. Item classification (`/saveItem`) and sale transmission (`/saveTrnsSalesOsdc`) use East Africa Time (`Africa/Nairobi`) timestamps (`yyyyMMddHHmmss`), KRA tax codes (`A` exempt 0%, `B` VAT 16%, `C` zero-rated 0%, `D` non-VAT 0%, `E` reduced 8%), and produce the official verification QR URL (`etims.kra.go.ke/common/link/etims/receipt/indexEtimsReceiptData?Data=...`) rendered directly onto PDF invoices.
- **SMS Ledger + Outbox Pattern**: Before dispatching an SMS job, the service writes a row to `sms_messages` (tracking `QUEUED` -> `SENT` / `FAILED`) and reserves metered platform credits if applicable. The worker claims `sms.send` jobs and updates the ledger atomically; `cron.smsSweep` recovers stalled rows and releases expired credit reservations every 5 minutes.
- **Email Deliverability, Mandatory Billing Streams & Consent Compliance**: Every non-test email belongs to a declared stream (`PLATFORM_UPDATES`, `ACCOUNT`, `PROJECT_INVITES`, `ORG`). Mandatory billing streams (`ACCOUNT`, `ORG`) and maintenance notices (`mandatory: true`) are always delivered without unsubscribe links, while platform billing emails to users not opted in to product updates carry a subtle **"Get product updates"** consent link recording explicit opt-in in `email_consents`. Optional streams (`PLATFORM_UPDATES`, `PROJECT_INVITES`) append signed HMAC preference/unsubscribe footers (`EMAIL_LINK_SECRET`) and RFC 8058 `List-Unsubscribe` / `List-Unsubscribe-Post` headers, enforce fail-closed `email_suppressions` / `email_unsubscribes` checks, and retry transient `4xx`/socket SMTP errors cleanly.

---

## 8. Visual Design System: Philosophy, Colors & Theme Engine

The visual language is defined centrally in `public/css/app.css` (structural base tokens) and finalized in **`public/css/design-system.css`**, which is intentionally loaded **last** in every authenticated and auth layout so it serves as the single authoritative token and component override sheet.

<!-- DIAGRAM:diagram_color_palette|Figure 5: Complete Paper & Ink color palette showing Brand Orange ramp, warm stone neutrals, semantic status chips, Dark Theme tokens, Gantt colors, CVD chart series, and 9 client document swatches. -->

### 8.1 The "Paper and Ink" Design Philosophy

To maintain a timeless, calm, productivity-first aesthetic across all applications built with this system, enforce these six non-negotiable visual rules:

1. **Paper and Ink Palette**: Ground the interface in warm stone/parchment neutrals (`#FFFFFF`, `#FAFAF9`, `#F5F5F4` against deep warm ink `#1C1B18`), paired with **one** brand accent (**Brand Orange** `#C85206`) and desaturated semantic status colors. Avoid cold generic Tailwind slate/indigo/cyan/violet defaults.
2. **Flat Surfaces Separated by Hairlines**: Cards, panels, tables, and sidebars sit flat on the canvas separated by `1px solid var(--border-color)`. Resting surfaces carry **zero box shadow** (`--shadow-xs: none`) and **zero decorative colored accent stripes** on left or top card edges.
3. **Shadows Only on Floating Layers**: Reserve elevation (`--shadow-md`, `--shadow-lg`, `--shadow-xl`) exclusively for elements floating above the page plane: dropdown menus, searchable selects, date/time popovers, floating toasts, and modal dialogs.
4. **Strict Sentence Case Everywhere**: Never use `text-transform: uppercase` with wide letter-spacing on table headers, KPI labels, sidebar section titles, or form headings. Plain sentence-case small labels read as refined software rather than generic admin templates.
5. **Tabular Figures for Data**: Apply `font-variant-numeric: tabular-nums` to all tables, KPI counters, monetary values, dates, and monospace codes so decimal points and columns align vertically.
6. **Calm Status Communication**: Display statuses with crisp text inside square-cornered (`4px` radius) softly tinted tags -- **zero animated pulse dots or blinking live indicators** anywhere in the UI.

### 8.2 Primary Brand Accent Ramp (Brand Orange)

All interactive CTAs and links are engineered to pass **WCAG AA contrast (>= 4.5:1)** in both Light Mode and Dark Mode:

| Token | Light Mode Hex | Dark Mode Hex | Usage & Contrast Guidance |
|---|---|---|---|
| `--primary-50` | `#FFF7ED` | -- | Subtle warm tint / hover wash |
| `--primary-100` | `#FFEDD5` | -- | Light badge background |
| `--primary-200` | `#FED7AA` | -- | Soft warm border / illustration accent |
| `--primary-300` | `#FDBA74` | -- | Secondary highlight |
| `--primary-400` | `#FB923C` | `#D9894F` | Dark-mode icon highlight / secondary accent |
| `--primary-500` | `#D95B06` | `#C0652C` | Brand primary token (`--brand-primary` in dark) |
| `--primary-600` | `#C85206` | `#B4581F` | **Primary CTA Button (`--primary`)** -- AA compliant with `#FFFFFF` text (4.7:1 dark) |
| `--primary-700` | `#A84304` | `#9A4A19` | Primary CTA hover & Light Mode `--text-link` |
| `--primary-800` | `#8A3606` | `#7E3D16` | Deep pressed state & primary badge foreground (`#FBEEE4` bg) |
| `--primary-900` | `#74310A` | -- | High-contrast warm dark ink |
| `--primary-subtle` | `#FFF7ED` | `rgba(192, 101, 44, 0.14)` | Selected row or subtle accent surface |
| `--focus-ring` | `0 0 0 3px rgba(200, 82, 6, 0.22)` | `0 0 0 3px rgba(240, 160, 102, 0.28)` | Accessible keyboard `:focus-visible` halo |

### 8.3 Warm Neutral Scale, Surfaces, Text & Borders (Light vs Dark)

Legacy `--slate-*` variable names are preserved for backward compatibility across module stylesheets, while `design-system.css` remaps their values onto the warm stone neutral ramp:

| Semantic Token | Light Mode (`:root`) | Dark Mode (`[data-theme="dark"]`) | Role |
|---|---|---|---|
| `--bg-primary` | `#FFFFFF` | `#161513` | Main page canvas & top navbar background |
| `--bg-secondary` / `--bg-elevated` | `#FFFFFF` | `#1E1D1A` | Cards, panels, modals, dropdown surfaces |
| `--bg-tertiary` | `#F5F5F4` | `#24231F` | Table headers, hover rows, modal footers, neutral badges |
| `--bg-input` | `#FFFFFF` | `#1A1917` | Form inputs, selects, textareas |
| `--bg-sidebar` | `#FFFFFF` | `#12110F` | Navigation sidebar canvas |
| `--bg-sidebar-hover` | `#F5F5F4` | `rgba(255, 255, 255, 0.05)` | Sidebar link hover wash |
| `--bg-sidebar-active` | `#F2F1EF` | `#24231F` | Active navigation item fill |
| `--bg-overlay` | `rgba(28, 27, 24, 0.42)` | `rgba(0, 0, 0, 0.60)` | Modal & mobile drawer backdrop |
| `--bg-glass` | `rgba(255, 255, 255, 0.92)` | `rgba(30, 29, 26, 0.94)` | Translucent sticky bar surfaces |
| `--text-primary` | `#1C1B18` | `#F2F0EB` | Headings, primary table cells, KPI values (WCAG AAA) |
| `--text-secondary` | `#3F3C36` | `#D9D5CD` | Body text, form labels, secondary table cells |
| `--text-tertiary` / `--text-muted` | `#5C5850` | `#B3AEA4` | Subtitles, hints, metadata, table column headers (WCAG AA) |
| `--text-link` | `#A84304` | `#F0A066` | Hyperlinks & `.card-action-link` |
| `--text-sidebar-section` | `#6B675F` | `#9C978D` | Sidebar group labels |
| `--border-color` | `#E7E5E4` | `#302E29` | Hairline card, table, navbar, and sidebar dividers |
| `--border-color-strong` | `#D6D3D1` | `#403D37` | Form inputs, secondary button borders, active dividers |

Warm neutral steps (`--slate-50` through `--slate-950`):
- **Light**: `#FAFAF9` (50), `#F5F5F4` (100), `#E6E3DE` (200), `#D4D0C9` (300), `#A8A39A` (400), `#7A756C` (500), `#5C5850` (600), `#3F3C36` (700), `#2A2824` (800), `#1C1B18` (900), `#12110F` (950).
- **Dark**: `#1E1D1A` (50), `#262521` (100), `#33312C` (200), `#4A4740` (300), `#7A756C` (400), `#A39E94` (500), `#C2BDB3` (600), `#D9D5CD` (700).

### 8.4 Semantic Status, Specialized Visualization & Marketing Palettes

| Palette Family | Token / State | Light Foreground | Light Surface | Dark Foreground | Dark Surface |
|---|---|---|---|---|---|
| **Status: Success** | `--success` | `#2F7D4F` / `#1F5C38` | `#E7F2EA` | `#8CC7A2` | `rgba(95, 167, 124, 0.14)` |
| **Status: Warning** | `--warning` | `#A86700` / `#7A4A00` | `#FAF0DC` | `#E3B66B` | `rgba(214, 154, 58, 0.14)` |
| **Status: Error** | `--error` | `#B4372B` / `#8C2A20` | `#FAE9E6` | `#EC9A90` | `rgba(217, 116, 106, 0.14)` |
| **Status: Info** | `--info` | `#3B6496` / `#2C4B72` | `#EAF0F7` | `#A9C0DB` | `rgba(111, 147, 189, 0.16)` |
| **Gantt Bars** | Done / Active / Review / Todo / Late | `#7E9C88`, `#C85206`, `#6B5B95`, `#6B675F`, `#B4372B` | -- | Same semantic hues | -- |
| **CVD Analytics Charts** | `--series-1` / `2` / `3` | `#257DE0` (Blue), `#F47230` (Orange), `#00B894` (Aqua) | Grid `#ECEBE9` | `#338CED`, `#E76624`, `#00A888` | Grid `#2C2B27` |
| **Public Marketing (`landing.css`)** | Page / Surface / Subtle / Ink | Ink `#16181D`, Muted `#5B616C`, Faint `#8A909A` | `#FBFAF8`, `#FFFFFF`, `#F4F2EF` | Light-first editorial | Border `#E7E4DF` |
| **Auth Brand Panel** | `.auth-brand-panel` | Headline `#F6F5F2`, Sub `#B8B3A9`, Label `#8F8A80` | Warm Ink `#1C1B18` | Consistent warm ink | Divider `rgba(246,245,242,0.12)` |
| **Client Document Swatches (9)** | PDF Accent Picker | Brand Orange `#E8650A`, Indigo `#4F46E5`, Emerald `#059669`, Sapphire `#2563EB`, Ruby `#DC2626`, Amber `#D97706`, Slate `#475569`, Purple `#9333EA`, Teal `#0891B2` | White A4 paper | Isolated from dark chrome | Preserved for client printing |

### 8.5 Theme Engine Mechanics (`public/js/app.js`)

- **Activation Attribute**: `<html lang="en" data-theme="light">` toggled to `data-theme="dark"` on click of `#themeToggle`.
- **Persistence & OS Preference**: Reads `localStorage.getItem('pmerp-theme')`; if unset, respects `window.matchMedia('(prefers-color-scheme: dark)').matches`.
- **Mobile Status Bar Synchronization**: `ThemeManager.apply(theme)` dynamically updates every `<meta name="theme-color">` tag to `#FFFFFF` (light) or `#161513` (dark) and strips the `media` attribute so mobile browser chrome matches the active app top bar seamlessly.
- **Dark-Mode Toast Opaque Layering**: Floating alerts in dark mode layer translucent status tints over solid `--bg-elevated` using `background: linear-gradient(rgba(... 0.24), rgba(... 0.24)), var(--bg-elevated)` plus `--shadow-lg` so underlying text never bleeds through.

---

## 9. Typography, Iconography & Brand Asset Standards

<!-- DIAGRAM:diagram_design_system_ui|Figure 6: IBM Plex typography hierarchy, application shell wireframe geometry, and Paper-and-Ink component specimens. -->

### 9.1 Font Families & Loading Standard

All three layouts (`main.ejs`, `auth.ejs`, `public.ejs`) and HTML PDF templates load the **IBM Plex** typeface pair via Google Fonts with `preconnect` and `display=swap`:

```html
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=IBM+Plex+Mono:wght@400;500;600&family=IBM+Plex+Sans:ital,wght@0,400;0,500;0,600;0,700;1,400&display=swap" rel="stylesheet">
```

- **Primary UI Sans (`--font-family`)**: `'IBM Plex Sans', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif` (weights `400`, `500`, `600`, `700`, italic `400`).
- **Technical & Financial Monospace (`--font-mono`)**: `'IBM Plex Mono', ui-monospace, SFMono-Regular, Menlo, Consolas, monospace` (weights `400`, `500`, `600`). Used for invoice/quotation codes, currency amounts on marketing mocks, API keys, cron schedules, and timestamps.
- **Micro-Typographic Enhancements**:
  - `text-rendering: optimizeLegibility`, `-webkit-font-smoothing: antialiased`, `-moz-osx-font-smoothing: grayscale`.
  - `font-feature-settings: 'cv02', 'cv03', 'cv04', 'cv11'` on `body`.
  - `text-wrap: balance` on headings (`.page-title`, `.card-title`, `.modal-title`, `h1`–`h6`) and `text-wrap: pretty` on prose (`p`, `li`, `.page-subtitle`, `.form-hint`, `.empty-state-message`).
  - `font-variant-numeric: tabular-nums` on all tables, `.kpi-value`, `.amount`, `.money`, `.font-mono`, and `code`.
  - Italic tags `em` and non-icon `i` reset to `font-style: normal` in app chrome for crisp clarity.

### 9.2 Complete Type Scale Reference

| Token | Size (`rem` / `px`) | Weight | Line Height / Tracking | Canonical Use |
|---|---|---|---|---|
| `--text-xs` | `0.75rem` / `12px` | `500` | `1.33` / `0` | Status tags, sidebar section titles, spec-list labels, micro hints |
| `--text-sm` | `0.8125rem` / `13px` | `400–500` | `1.4` / `0` | Table headers, KPI labels, form labels, hints, small buttons, card subtitles |
| `--text-base` | `0.875rem` / `14px` | `400–500` | `1.5` / `0` | Default body copy, sidebar links (`450`), table cells, inputs, standard buttons |
| `--text-md` | `0.9375rem` / `15px` | `600` | `1.35` / `-0.012em` | Card titles, form section titles, sidebar brand name, empty-state titles |
| `--text-lg` | `1rem` / `16px` | `600` | `1.3` / `-0.012em` | Modal titles, `h4`, large button text |
| `--text-xl` | `1.125rem` / `18px` | `600` | `1.25` / `-0.015em` | Sub-section headings (`h3`) |
| `--text-2xl` | `1.375rem` / `22px` | `600` | `1.25` / `-0.015em` | App page titles (`.page-title`, `max-width: 40ch`), `h2` (`1.25rem` on mobile) |
| `--text-3xl` | `1.625rem` / `26px` | `600–700` | `1.15–1.2` / `-0.022em` | Top-level `h1`, KPI hero figures (`1.5rem` / `24px`, weight `600`) |
| Marketing Hero | `3rem` / `48px` | `600` | `1.08` / `-0.035em` | Public landing hero headline (`max-width: 15ch`) |

### 9.3 Iconography System (Unicons v4.0.8 Line)

Icons use a single uniform outline icon library across the entire application and marketing site for consistent stroke geometry:

- **CDN Link**: `https://unicons.iconscout.com/release/v4.0.8/css/line.css`
- **Markup Pattern**: `<i class="uil uil-<name>" aria-hidden="true"></i>`
- **Sizing Rules**: Buttons `16px` (`line-height: 1`), Sidebar icons `17px` inside `18x18px` box (`--text-tertiary` resting, `--primary-600` light / `#F0A066` dark when active), Empty-state icons `20px` inside `40x40px` neutral rounded tile (`--bg-tertiary`, `radius: 10px`), Toolbar buttons `16px` inside `32x32px` hit target.
- **Restraint Rules**: KPI cards hide decorative colored icon boxes (`.kpi-icon { display: none !important; }`) and project/template tabs omit icons to keep data dense and distraction-free.

| Semantic Action / Domain | Canonical Unicon Class | Semantic Action / Domain | Canonical Unicon Class |
|---|---|---|---|
| Dashboard / Overview | `uil-apps` | Create / Add | `uil-plus` |
| Projects / Folders | `uil-folder` | Edit / Update | `uil-edit` |
| Shared Workspace | `uil-share-alt` | Delete / Remove | `uil-trash-alt` |
| Invoices / Billing | `uil-receipt` | View / Preview | `uil-eye` |
| Quotations / Docs | `uil-file-alt` | Download PDF / Export | `uil-file-download-alt` |
| Expenses / Cash Out | `uil-money-withdraw` | Copy Link / Code | `uil-copy` |
| Accounting / Charts | `uil-chart-line` | Search / Filter | `uil-search`, `uil-filter` |
| Calendar / Schedule | `uil-calendar-alt` | Sync / Refresh / Renew | `uil-sync` |
| Maintenance Retainers | `uil-wrench` | Security / Lock / Shield | `uil-lock`, `uil-shield-check` |
| Team / Clients | `uil-users-alt`, `uil-user-square` | Notifications / Bell | `uil-bell` |
| Settings / Audit History | `uil-setting`, `uil-history` | Light / Dark Theme | `uil-sun`, `uil-moon` |
| Email / WhatsApp / SMS | `uil-envelope-alt`, `uil-whatsapp`, `uil-mobile-android` | Confirm / Close / Warning | `uil-check`, `uil-times`, `uil-exclamation-triangle` |

### 9.4 Brand Marks, Favicon & PWA Icon Suite

- **Vector Favicon (`public/favicon.svg`)**: `512x512` viewBox white-to-warm-tint rounded square (`rx="108"`, `#FFFFFF` -> `#FFF7ED`, stroke `#FED7AA`) depicting three staggered horizontal Gantt/timeline bars in Brand Orange gradients (`#E8650A` -> `#F97316`, `#FB923C`, `#FDBA74`) with a completed check circle (`#C85206`) and wordmark.
- **PWA Manifest (`public/manifest.json`)**: `display: "standalone"` (`display_override: ["standalone", "minimal-ui"]`), `background_color: "#161513"`, `theme_color: "#161513"`, 8 standard PNG sizes (`72`, `96`, `128`, `144`, `152`, `192`, `384`, `512`), 2 `maskable` adaptive icons (`192`, `512`), `apple-touch-icon.png` (`180x180`), and 3 app launcher shortcuts (`/dashboard`, `/projects`, `/invoices`).

---

## 10. Layout System, Spacing, Elevation, Motion & Reusable UI Components

### 10.1 Layout Shells & Spatial Tokens

Three EJS master layouts serve distinct product surfaces:

- **Authenticated Workspace Shell (`src/views/layouts/main.ejs`)**: Fixed left sidebar (`--sidebar-width: 260px`, collapsible to `70px`, off-canvas drawer below `1024px`), sticky top navbar (`--navbar-height: 60px`), centered main canvas (`--content-max-width: 1400px`), maintenance/read-only banners, flash alert stack, and hairline footer.
- **Split-Screen Auth Layout (`src/views/layouts/auth.ejs`)**: Sticky `420px` warm-ink left brand summary panel (`#1C1B18`, key/value `<dl>` capability strip) paired with a flexible right form canvas (`max-width: 440px` login card or `760px` multi-section registration form).
- **Public Marketing & Help Centre Layout (`src/views/layouts/public.ejs`)**: Sticky translucent header (`rgba(251,250,248,0.94)` with `blur(8px)`), `--wrap: 1140px` editorial grid, real application WebP screenshot frames (`src/views/partials/marketing-screenshot.ejs`, `.shot-card` hairline chrome, `.shot-switcher` interactive tabs, and accessible click-to-zoom `#shotLightbox` powered by `public/js/landing.js`), `og-preview.png` Open Graph previews, JSON-LD SEO structured data, and 5-column footer.

| Scale Category | Tokens & Values |
|---|---|
| **Spacing (4px base)** | `--space-1` (`4px`), `--space-1-5` (`6px`), `--space-2` (`8px`), `--space-2-5` (`10px`), `--space-3` (`12px`), `--space-4` (`16px`), `--space-5` (`20px`), `--space-6` (`24px`), `--space-8` (`32px`), `--space-10` (`40px`), `--space-12` (`48px`), `--space-16` (`64px`), `--space-20` (`80px`) |
| **Border Radii** | Status Tag (`4px`), `--border-radius-sm` (`6px`), `--border-radius` / `-md` (`8px`), `--border-radius-lg` (`10px`), `--border-radius-xl` (`12px`), `--border-radius-full` (`9999px`) |
| **Z-Index Layers** | `--z-dropdown` (`100`), `--z-sticky` (`200`), `--z-overlay` (`300`), `--z-modal` (`400`), `--z-toast` (`500`), `--z-tooltip` (`600`) |
| **Elevation (Light)** | `--shadow-xs: none`; `--shadow-sm: 0 1px 2px rgba(28,27,24,0.06)`; `--shadow-md: ... 0 4px 12px -2px rgba(28,27,24,0.08)`; `--shadow-lg: ... 0 12px 32px -8px rgba(28,27,24,0.18)`; `--shadow-xl: ... 0 24px 48px -12px rgba(28,27,24,0.24)` |
| **Elevation (Dark)** | Deep neutral shadows `rgba(0,0,0,0.40)` to `rgba(0,0,0,0.70)` on floating layers only |
| **Motion & A11y** | Fast `150ms`, Base `200ms`, Slow `300ms` (`cubic-bezier(0.4, 0, 0.2, 1)`); global `@media (prefers-reduced-motion: reduce)` collapses all animations/transitions to `0.01ms` |

### 10.2 Responsive Breakpoints & Mobile Table Transformation

Key responsive breakpoints: `1480px` (5-column single-row KPI desktop), `1180px`, `1024px` (off-canvas sidebar drawer), `960px`, `768px` (mobile layout + cardified tables), `640px`, and `480px`.

- **Desktop Tables (`>= 769px`)**: Horizontal scroll inside `.table-responsive` with the last `.cell-actions` column pinned via `position: sticky; right: 0` and a hairline left seam (`inset 1px 0 0 var(--border-color)`) so row actions remain reachable on wide financial ledgers.
- **Mobile Tables (`<= 768px`)**: `ui-components.js` automatically copies column header text into `data-label` attributes. CSS hides `<thead>` and transforms every `<tr>` into a clean two-column CSS Grid row: `.cell-primary` sits top-left as the bold title, `.cell-status` floats top-right next to it, every remaining cell renders as a `label | value` flex row via `td[data-label]::before`, and `.cell-actions` wraps cleanly at the bottom. Columns marked `.hide-sm` are omitted on small screens; wide matrices (`.permissions-matrix-table`) opt out and retain horizontal scroll.

### 10.3 Reusable Component Specification Catalog

- **Flat Hairline Cards (`.card`)**: `background: var(--bg-elevated)`, `1px solid var(--border-color)`, `radius: 10px`, `box-shadow: none`. Header (`14px 20px`, `min-height: 52px`), Body (`20px`), Footer (`border-top`, transparent bg). Header action links use plain underlined `.card-action-link` text rather than boxed buttons.
- **Hairline-Divided KPI Strip (`.kpi-grid`, `.kpi-grid-5`)**: Instead of floating individual KPI boxes, `.kpi-grid` uses `gap: 1px` over `background: var(--border-color)` inside a single rounded hairline frame (`radius: 10px`). `.kpi-grid-5` renders 3+2 balanced cards on standard laptops (zero orphan row), 5-across at `>= 1480px`, and 2+2+1 full-width on mobile.
- **Buttons (`.btn`)**: `min-height: 36px` (`xs: 26px`, `sm: 30px`, `lg: 42px`), `padding: 0 14px`, `radius: 8px`, `font-weight: 500`, `box-shadow: none`, zero active scale jump. Six variants: `.btn-primary` (`#C85206`), `.btn-secondary` (surface + `--border-color-strong`), `.btn-ghost` (transparent), `.btn-success` (`#2F7D4F`), `.btn-danger` (`#B4372B`), `.btn-outline-danger`, plus `32x32px` `.btn-icon`.
- **Status Tags (`.badge`)**: `min-height: 20px`, `padding: 2px 7px`, `radius: 4px`, `font-size: 12px`, `font-weight: 500`, zero border, zero pulse dots. Variants: `primary`, `success`, `warning`, `danger`, `info`, `neutral`.
- **Forms & Enhanced Pickers**: `38px` input height (`32px` compact), `8px` radius, `accent-color: var(--primary-600)` on checkboxes/radios, `3px` orange focus halo. Enhanced automatically by `ui-components.js` with Searchable Selects (`.ss-wrapper` supporting keyboard navigation and optgroups), Flowbite Datepicker (`288px` popover, `--shadow-lg`), custom matching Timepicker (`.fb-timepicker-popover`), and Quick Date Range Presets (`[data-date-preset]`).
- **Modals, Toasts, Tabs & Spec Lists**: Modals (`radius: 12px`, `--shadow-xl`, `max-width: 560px`, full-width minus `24px` on mobile), non-blocking auto-dismissing toasts (`5.5s`–`6s`), underline tabs (`2px` `--text-primary` bottom bar), compact `<dl class="spec-list">` hairline grids for metadata facts, `.skeleton` blocks, `aria-busy="true"` centered spinner overlay, and a `2px` brand-orange `.page-loading-bar` at the top viewport edge.
- **Stylesheet Cascade Order (Mandatory)**:
  1. `/css/app.css` (structural base & layout)
  2. `/css/components.css` (component geometry)
  3. `/css/dashboard.css` (dashboard grids)
  4. `/css/pickers-and-selects.css` (date/time/select widgets)
  5. **`/css/design-system.css` (canonical Paper-and-Ink tokens & overrides -- ALWAYS LAST before page styles)**
  6. `/css/notifications.css` + page-specific `<%- style %>`

### 10.4 Isolated Client-Facing PDF Document Templates

Client-facing invoices, quotations, and receipts use **8 dedicated A4 templates** (`modern`, `corporate`, `classic`, `creative`, `executive`, `compact`, `minimal`, `bold`) paired with 9 tenant accent color swatches, 17 document display toggles, and 22 receipt fields. These templates are deliberately **excluded from `design-system.css`** so dark-mode application chrome never corrupts printable white-paper client documents.

---

## 11. Frontend Architecture, Asset Pipeline & PWA Strategy

### 11.1 Zero-Framework Progressive Enhancement & View Hygiene

- **Strict Zero-Inline-Code Rule**: Every `.ejs` file contains **zero** `<style>` blocks, **zero** `style="..."` attributes, **zero** inline `<script>` tags (except `application/ld+json` SEO schema and `application/json` data islands), **zero** `on*=` attributes, and **zero** `javascript:` URIs. Dynamic bar widths/heights pass through `data-w`, `data-h`, and `data-grow` attributes hydrated by `public/js/msg-charts.js`.
- **IIFE Module Convention**: Client scripts (`public/js/*.js`) wrap cleanly in `(function () { 'use strict'; ... })();` with zero global namespace pollution, attaching listeners on `DOMContentLoaded`.
- **Dependency-Free SVG Visualizations (`public/js/admin-analytics.js`)**: Builds crisp, responsive line, bar, and stacked bar charts directly via `document.createElementNS('http://www.w3.org/2000/svg', ...)` reading JSON data from `<script type="application/json">` and inheriting theme-aware colors from CSS classes `.s1`, `.s2`, and `.s3`.

### 11.2 Webpack 5 Production Asset Pipeline (`webpack.config.js`)

Running `npm run build:assets` transforms all assets under `public/js/`, `public/css/`, `public/vendor/`, and `public/sw.js` into `public/obfuscated/` while preserving original readable sources intact:

- **CSS Pipeline**: `css-loader` (`url: false`, `import: false`) -> `MiniCssExtractPlugin` -> `CssMinimizerPlugin` (strips all comments and whitespace) + `RemoveEmptyCssJsChunksPlugin` (deletes stub `.js` chunks emitted for CSS entries).
- **JavaScript Obfuscation**: `WebpackObfuscator` targeting `['web', 'es2018']` with `devtool: false` (zero source maps), `compact: true`, `controlFlowFlattening: true` (`0.45`), hexadecimal identifier renaming, `numbersToExpressions: true`, base64-encoded shuffled/rotated string arrays (`0.75`), and string chunk splitting (`10` chars).
- **Content-Hash Cache Busting**: `WriteBuildVersionPlugin` hashes every emitted file with SHA-256 to write `public/obfuscated/build-version.txt` (`obf-<12-hex>`), exposed to EJS layouts as `res.locals.assetVersion` and appended as `?v=<%= assetVersion %>`.
- **Fail-Closed Serving (`src/utils/staticAssets.ts`)**: In production, `/js`, `/css`, and `/vendor` serve exclusively from `public/obfuscated/*` with `Cache-Control: public, max-age=0, must-revalidate` + `ETag` and terminate any miss with HTTP `404` so requests never fall through to readable files in `public/`.

### 11.3 Progressive Web App & Service Worker (`public/sw.js`)

- Pre-caches core CSS, JS, Flowbite Datepicker, favicon, manifest, and app icons during `install` (`STATIC_CACHE`), cleans outdated cache versions on `activate`, and uses **network-first** for dynamic HTML/API routes with **cache-first** for static assets.
- `/sw.js` is served with `Cache-Control: no-cache, no-store, must-revalidate` and `Service-Worker-Allowed: /` so clients pick up releases immediately.
- Integrates directly with Firebase Cloud Messaging (`public/js/notifications.js`) to display background Web Push notifications across Chrome, Edge, Firefox, desktop PWAs, Android, and iOS 16.4+ home-screen apps.

---

## 12. Blueprint Replication Guide: Starting a New Application

Use this section as a direct, repeatable playbook when spinning up any new web application or SaaS platform on this architecture and design system.

### 12.1 Copy-Paste Starter Design Tokens (`design-system.css`)

Drop this canonical token block into your new application's final stylesheet (loaded after base styles) to inherit the exact Paper-and-Ink light and dark themes:

```css
:root {
  /* Typography */
  --font-family: 'IBM Plex Sans', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
  --font-mono: 'IBM Plex Mono', ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;

  /* Brand Orange Ramp (WCAG AA compliant CTA: --primary-600) */
  --primary-50: #FFF7ED;  --primary-100: #FFEDD5; --primary-200: #FED7AA;
  --primary-300: #FDBA74; --primary-400: #FB923C; --primary-500: #D95B06;
  --primary-600: #C85206; --primary-700: #A84304; --primary-800: #8A3606; --primary-900: #74310A;
  --primary: var(--primary-600); --primary-hover: var(--primary-700);

  /* Warm Stone Neutrals (Paper & Ink) */
  --slate-50: #FAFAF9;  --slate-100: #F5F5F4; --slate-200: #E6E3DE; --slate-300: #D4D0C9;
  --slate-400: #A8A39A; --slate-500: #7A756C; --slate-600: #5C5850; --slate-700: #3F3C36;
  --slate-800: #2A2824; --slate-900: #1C1B18; --slate-950: #12110F;

  /* Surfaces, Text & Hairlines */
  --bg-primary: #FFFFFF;    --bg-secondary: #FFFFFF;  --bg-tertiary: #F5F5F4;
  --bg-elevated: #FFFFFF;   --bg-input: #FFFFFF;      --bg-sidebar: #FFFFFF;
  --bg-sidebar-hover: #F5F5F4; --bg-sidebar-active: #F2F1EF;
  --text-primary: #1C1B18;  --text-secondary: #3F3C36; --text-tertiary: #5C5850;
  --text-muted: #5C5850;    --text-link: #A84304;      --text-inverse: #FFFFFF;
  --border-color: #E7E5E4;  --border-color-strong: #D6D3D1;

  /* Desaturated Semantic Status */
  --success: #2F7D4F; --success-light: #E7F2EA; --success-dark: #1F5C38;
  --warning: #A86700; --warning-light: #FAF0DC; --warning-dark: #7A4A00;
  --error:   #B4372B; --error-light:   #FAE9E6; --error-dark:   #8C2A20;
  --info:    #3B6496; --info-light:    #EAF0F7; --info-dark:    #2C4B72;

  /* Radii, Layout & Focus */
  --border-radius-sm: 6px; --border-radius: 8px; --border-radius-lg: 10px; --border-radius-xl: 12px;
  --sidebar-width: 260px;  --navbar-height: 60px; --content-max-width: 1400px;
  --focus-ring: 0 0 0 3px rgba(200, 82, 6, 0.22);
}

[data-theme="dark"] {
  --bg-primary: #161513;    --bg-secondary: #1E1D1A;  --bg-tertiary: #24231F;
  --bg-elevated: #1E1D1A;   --bg-input: #1A1917;      --bg-sidebar: #12110F;
  --bg-sidebar-hover: rgba(255, 255, 255, 0.05);      --bg-sidebar-active: #24231F;
  --text-primary: #F2F0EB;  --text-secondary: #D9D5CD; --text-tertiary: #B3AEA4;
  --text-muted: #B3AEA4;    --text-link: #F0A066;
  --primary-400: #D9894F; --primary-500: #C0652C; --primary-600: #B4581F; --primary-700: #9A4A19;
  --border-color: #302E29;  --border-color-strong: #403D37;
  --success-light: rgba(95,167,124,0.14);  --success-dark: #8CC7A2;
  --warning-light: rgba(214,154,58,0.14);  --warning-dark: #E3B66B;
  --error-light:   rgba(217,116,106,0.14); --error-dark:   #EC9A90;
  --info-light:    rgba(111,147,189,0.16); --info-dark:    #A9C0DB;
  --focus-ring: 0 0 0 3px rgba(240, 160, 102, 0.28);
}
```

### 12.2 Step-by-Step New Application Bootstrap Checklist

1. **Scaffold Core Foundation**: Copy `tsconfig.json`, `webpack.config.js`, `ecosystem.config.js`, `src/config/{app,database,securityChecks}.ts`, and `src/utils/{crypto,clientIp,logger,pagination,staticAssets}.ts`.
2. **Wire Security & Request Pipeline**: Copy `src/middleware/{auth,rbac,tenant,requestOrigin,rateLimit,validation,upload,seo,errorHandler}.ts` and replicate the exact 13-stage middleware order from `src/app.ts`.
3. **Provision Zero-Redis Infrastructure Tables**: Run the baseline migrations for `user_sessions`, `background_jobs`, `scheduled_job_runs`, `rate_limit_buckets` (`UNLOGGED`), `audit_logs`, and `error_logs`, then copy `src/queue/{jobQueue,jobTypes}.ts` and `src/workers/{jobRunner,scheduler}.ts`.
4. **Adopt the Paper-and-Ink UI Foundation**: Copy `src/views/layouts/{main,auth,public}.ejs`, `src/views/partials/{sidebar,navbar,alerts,footer}.ejs`, `public/css/{app,components,design-system,pickers-and-selects,landing}.css`, `public/js/{app,ui-components,pwa}.js`, `public/sw.js`, and `public/manifest.json`. Swap only `--primary-50..900` if a future brand requires a different primary hue (ensuring `--primary-600` maintains >= 4.5:1 contrast with white text in both light and dark themes).
5. **Enable Automated Architecture Guardrails**: Copy `tests/architectureAndAssets.test.ts` and configure CI to run `npm run build && npm test` on every commit so Models-Only SQL, zero-inline-JS/CSS, and obfuscation integrity remain permanently enforced.
6. **Deploy with 3-Layer Scaling**: Create a `chmod 600` `.env.production` with fresh 48-byte hex random secrets (`SESSION_SECRET`, `ENCRYPTION_KEY`, `EMAIL_LINK_SECRET`), enable `STRICT_SECURITY_CHECKS=true`, deploy PM2 (`pm2 start ecosystem.config.js --env production`), and install `deploy/nginx/`, `deploy/cloudflare/`, and `deploy/pgbouncer/`.

### 12.3 Sanitized Environment Variable Blueprint

Never commit real credentials. Every new application built on this stack should organize `.env.example` into these standard groups:

| Group | Essential Environment Variables (Placeholders Only) |
|---|---|
| **App & URLs** | `NODE_ENV`, `PORT`, `APP_NAME`, `APP_URL=https://app.example.com`, `TRUSTED_ORIGINS` |
| **PostgreSQL & Pooling** | `DATABASE_URL=postgresql://user:pass@127.0.0.1:6432/db`, `DATABASE_DIRECT_URL=postgresql://user:pass@127.0.0.1:5432/db`, `WEB_DB_POOL_MAX=15`, `WORKER_DB_POOL_MAX=10` |
| **Secrets & Security** | `SESSION_SECRET` (48B hex), `ENCRYPTION_KEY` (48B hex), `EMAIL_LINK_SECRET` (48B hex), `JWT_SECRET`, `STRICT_SECURITY_CHECKS=true` |
| **Process & Worker Sizing** | `WEB_INSTANCES=2`, `WORKER_INSTANCES=1`, `START_EMBEDDED_WORKER=false`, `WORKER_QUEUES`, `WORKER_RUN_SCHEDULER=true`, `QUEUE_*_CONCURRENCY`, `QUEUE_*_RATE_PER_SEC` |
| **Rate Limits** | `RATE_LIMIT_WRITES_PER_MIN=240`, `RATE_LIMIT_MESSAGES_PER_MIN=30`, `RATE_LIMIT_IMPORTS_PER_10MIN=20`, `RATE_LIMIT_EXPORTS_PER_10MIN=40` |
| **Object Storage (R2)** | `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET_NAME`, `R2_PUBLIC_URL`, `UPLOAD_DIR=public/uploads`, `MAX_FILE_SIZE=10485760` |
| **Payments & Tax** | `DARAJA_*` (env, consumer key/secret, passkey, shortcode), `PAYPAL_*`, `ETIMS_SANDBOX_URL`, `ETIMS_PRODUCTION_URL` (tenant & platform keys stored encrypted in DB) |
| **Messaging & Push** | `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`, `SMTP_POOL_MAX_CONNECTIONS=3`, `FIREBASE_*`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` |

> **SECURITY:** Generate production secrets with `node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"`. Changing `ENCRYPTION_KEY` on a live system renders existing AES-256-GCM secrets unreadable -- always run a key-rotation migration before replacing it.
