# PM & ERP SaaS (`pm-erp-saas`)

Multi-Tenant Project Management, Invoicing, Recurring Billing, Accounting, and ERP SaaS Platform built with Node.js, TypeScript, Express 5, EJS, and PostgreSQL.

Developed and maintained by **Free Style Code Technologies**.

---

## Documentation

Complete technical and operational documentation is available in the [`docs/`](docs/) directory in Word (`.docx`), PDF (`.pdf`), and Markdown (`.md`) formats:

| Document | Markdown | Word (`.docx`) | PDF (`.pdf`) | Description |
|---|---|---|---|---|
| **API Documentation** | [`docs/API_Documentation.md`](docs/API_Documentation.md) | [`docs/API_Documentation.docx`](docs/API_Documentation.docx) | [`docs/API_Documentation.pdf`](docs/API_Documentation.pdf) | Complete reference for all HTTP routes, interactive JSON APIs, binary exports, authentication, RBAC, CSRF/rate limiting, and external webhooks (Safaricom M-Pesa Daraja, Paystack, Meta WhatsApp). |
| **System Manual** | [`docs/System_Manual.md`](docs/System_Manual.md) | [`docs/System_Manual.docx`](docs/System_Manual.docx) | [`docs/System_Manual.pdf`](docs/System_Manual.pdf) | End-to-end user guide, workspace administration handbook, Super Admin operations guide, database/worker architecture, deployment, scaling, security controls, and troubleshooting playbook. |
| **Architecture & Design Blueprint** | [`docs/System_Architecture_and_Design_Blueprint.md`](docs/System_Architecture_and_Design_Blueprint.md) | [`docs/System_Architecture_and_Design_Blueprint.docx`](docs/System_Architecture_and_Design_Blueprint.docx) | [`docs/System_Architecture_and_Design_Blueprint.pdf`](docs/System_Architecture_and_Design_Blueprint.pdf) | Reusable blueprint covering system design, backend architecture, tech stack, 6-layer security, 3rd-party API integrations, design patterns, IBM Plex typography, Unicons iconography, Paper-and-Ink color/theme tokens, components, and starter checklists for new applications. |
| **Scaling & Edge Guide** | [`deploy/README.md`](deploy/README.md) | -- | -- | Production setup for Cloudflare edge rate limiting, Nginx reverse proxy hardening, and PgBouncer transaction pooling. |
| **Documentation Build Tools** | [`docs/tools/README.md`](docs/tools/README.md) | -- | -- | Reproducible scripts (`docs/tools/build.sh`) to regenerate Word, PDF, and PNG diagrams from the Markdown sources and run zero-emoji/integrity audits. |
| **Built-In Help Centre** | Served live at `/docs` | -- | -- | In-app searchable knowledge base (13 public categories + restricted Platform Administration category for `SUPER_ADMIN` users) with contextual "Guide for this page" sidebar links. |

---

## Core Capabilities

- **Multi-Tenant Organizations and Granular RBAC**: Strict row-level `tenant_id` isolation across 60 PostgreSQL tables (29 idempotent migrations), 6 hierarchical roles (`SUPER_ADMIN`, `TENANT_OWNER`, `PROJECT_MANAGER`, `ACCOUNTANT`, `TEAM_MEMBER`, `CLIENT_PORTAL`), customizable 11-module permissions (`none`, `view`, `manage`), and `ALL` vs `ASSIGNED` project scoping.
- **Projects, Tasks, Interactive Gantt Charts, Assets, and Shared Workspace**: Project budgets, task dependencies with circular-chain prevention, drag/resize Gantt scheduling, 8-format Gantt exports (`pdf`, `png`, `jpeg`, `svg`, `xlsx`, `csv`, `json`, `mspdi` XML), 15 MB magic-byte-verified project document preview/storage, tenant & client-issued Project Assets register (`/assets`) with custody history, auto-client linking (`trg_clients_link_assets`), and safe CSV/XLSX bulk import/export, external collaborator and client email invitations (`/invite/:token`), shared workspace (`/workspace`), and client change proposals.
- **Quotations, Branded Invoicing, Receipts, Expense Costing, and KRA eTIMS**: Standalone or client/project-linked Quotations and Invoices across 160+ ISO 4217 currencies, 8 branded PDF templates, 17 document display toggles, 22 receipt customization fields, bidirectional quote-to-invoice conversion, enhanced Expense Costing and Ongoing Cost Plans (`/expenses`, `expense_plans`, automated period accrual, and quotation cost import via `/expenses/quotable`), `VAT_16` / `EXEMPT` / `NON_VAT` tax calculations (`EXCLUSIVE` and `INCLUSIVE` pricing modes), and live KRA eTIMS OSCU e-invoicing with authentic QR codes.
- **Payment Collection and Subscription Billing**:
  - Public unauthenticated Client Payment Portal (`/pay/:token`) with M-Pesa STK Push, M-Pesa C2B Paybill/Till auto-reconciliation, card checkout (Stripe / Paystack / Flutterwave), manual payment proof uploads, and automated per-payment / final settlement PDF receipts.
  - Flexible SaaS billing supporting 30-day Subscription Trials, Paystack tokenized saved cards with automated renewals, PayPal Business Orders v2, Platform M-Pesa STK/C2B, geo-aware `KES` / `USD` pricing, Pay-Per-Document unlocking, read-only grace mode, and Super Admin whitelisting.
- **Recurring Maintenance Retainers and Operations Calendar**: Automated scheduled retainer invoicing (`WEEKLY` to `ANNUAL` + `CUSTOM` intervals) with retroactive accrued invoice generation, unified Operations Calendar, private revocable `.ics` iCal feeds (`/calendar/feed/:token`), and Google Calendar OAuth 2.0 direct push sync.
- **Multi-Channel Messaging, SMS, Broadcasts, Email Preferences, and Push Notifications**: Dual-mode Email (Platform quota or Custom SMTP) with signed per-stream unsubscribe links for optional streams (`/e/p/:token`, `/e/u/:token`, `email_suppressions`, `email_consents`, RFC 8058 one-click headers, mandatory billing/maintenance delivery, and in-app toggles under Notifications -> Settings -> Email), Meta WhatsApp Business Cloud API with webhook delivery receipts, 6-provider SMS gateway (`AFRICASTALKING`, `TEXIN`, `TEXTSMS`, `MOBILESASA`, `TWILIO`, `GENERIC_HTTP` with SSRF guard) plus metered Platform SMS, Firebase Cloud Messaging (FCM) Web/PWA Push notifications with quiet hours and snooze, and Super Admin Email Broadcast campaigns with time-zone personalization (`{{time:...}}`) and open/click tracking.
- **Scheduled Platform Maintenance and Live Platform Health**: Super Admin maintenance windows (`/admin/maintenance`) with WYSIWYG descriptions, viewer-local-time in-app banners, optional platform-wide write lockdown (`503` + `Retry-After`, preserving login, webhooks, notifications, and unsubscribe links), automated time-zone-aware email notices, auto-unlock polling (`/platform-status`), and a real-time Platform Health Overview (`GET /admin/maintenance/health`) monitoring PM2 processes, host CPU/RAM/disk/inodes, PostgreSQL pool/latency, job queue/scheduler freshness, Cloudflare R2/local storage, and 9 third-party integrations.
- **Accounting, Audit Logs, and Platform Analytics**: Cash flow, receivables, operating margin, VAT Position Estimator (Output vs Input VAT), immutable workspace audit logs (`/audit-logs`), privacy-preserving platform traffic and billing analytics (`/admin/analytics`), and multi-format `CSV`/`XLSX`/`PDF` exports.

---

## Architecture and Tech Stack

| Component | Technology |
|---|---|
| Runtime and Language | Node.js (CommonJS), TypeScript 5.9 |
| Web Server and Templates | Express 5, EJS (`express-ejs-layouts`), strict zero-inline-script/style CSP |
| Asset Pipeline | Webpack 5 (`mini-css-extract-plugin`, `css-minimizer-webpack-plugin`, `webpack-obfuscator`) serving `public/obfuscated/` in production |
| Database | PostgreSQL accessed via native `pg` connection pool (`src/models/` raw SQL boundary, 29 idempotent migrations across 60 tables) |
| Sessions, Job Queue, and Rate Limits | PostgreSQL (`user_sessions`, `background_jobs` with `FOR UPDATE SKIP LOCKED` + `LISTEN/NOTIFY`, `scheduled_job_runs`, `rate_limit_buckets`) -- zero Redis dependency |
| PDF and Exports | Dual-engine: Headless Chrome (`puppeteer-core`) with automatic `pdfkit` fallback; SheetJS `xlsx` (0.20.3) for spreadsheets |
| Object Storage | Cloudflare R2 (`@aws-sdk/client-s3`) with local `public/uploads/` fallback |
| Process Management and Scaling | PM2 (`pm-erp-saas` cluster + `pm-erp-worker` fork), Nginx, Cloudflare Edge, PgBouncer |

---

## Repository Structure

```text
.
|-- deploy/                  # Production Nginx, Cloudflare rate-limit, and PgBouncer scripts
|-- docs/                    # API Documentation, System Manual & Architecture Blueprint (Word, PDF, Markdown) + docs/tools/ build pipeline
|-- prisma/                  # Legacy Prisma baseline schema and seed helper
|-- public/                  # Static frontend JS/CSS/PWA assets, WebP product screenshots, and production obfuscated build
|-- src/
|   |-- app.ts               # Express 5 application entry point, middleware, and route mounts
|   |-- worker.ts            # Standalone background job runner and cron scheduler process
|   |-- config/              # App config, PostgreSQL pool, and startup security checks
|   |-- controllers/         # Thin HTTP controllers (27 modules)
|   |-- docs/                # Built-in /docs Help Centre content (13 public + restricted admin guides)
|   |-- middleware/          # Auth, RBAC, tenant isolation, maintenance lock, CSRF, rate limits, Zod, Multer + magic-byte checks
|   |-- models/              # Parameterized PostgreSQL SQL models (33 modules) and base schema.sql
|   |-- queue/               # PostgreSQL job queue primitives and 6 queue definitions
|   |-- routes/              # Express routers (23 route modules)
|   |-- scripts/             # Database initialization, seed, clean, screenshot capture, and 29 incremental migrations
|   |-- services/            # Business logic, payment gateways, assets, costing, eTIMS, PDF, messaging, analytics
|   |-- utils/               # AES-256-GCM crypto, magic-byte fileSignature, spreadsheetImport, tax, currencies, ICS
|   |-- views/               # EJS layouts, pages, and partials (zero inline JS/CSS)
|   `-- workers/             # Job runner, handlers, and 10 deduplicated cron tasks
|-- tests/                   # Jest test suites (architecture, security, billing, messaging, tax)
|-- ecosystem.config.js      # PM2 production web cluster and worker configuration
|-- .env.example             # Environment variable template (never commit .env or .env.production)
`-- package.json
```

---

## Quick Start (Local Development)

### Prerequisites

- Node.js 20+ and npm
- PostgreSQL 14+
- Optional: Google Chrome or Chromium for headless Chrome PDF/Gantt rasterization (falls back to `pdfkit` if unavailable)

### Installation and Setup

1. **Install dependencies:**
   ```bash
   npm ci
   ```

2. **Configure environment variables:**
   ```bash
   cp .env.example .env
   ```
   Edit `.env` with your PostgreSQL `DATABASE_URL`, strong random `SESSION_SECRET`, `EMAIL_LINK_SECRET`, and `ENCRYPTION_KEY` values (>= 32 characters, e.g. `node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"`), and optional integration keys.

3. **Initialize the database:**
   ```bash
   # Fresh initialization (creates DB if missing, runs all migrations, seeds plans + Super Admin)
   npm run db:deploy:init

   # Optional: populate development demo data (Acme Engineering Ltd + sample users/projects)
   npm run db:seed
   ```

4. **Start the application:**
   ```bash
   # Web server (runs embedded background worker by default when START_EMBEDDED_WORKER != 'false')
   npm run dev

   # Optional: run the background worker in a separate terminal
   npm run dev:worker
   ```

5. **Verify health:**
   ```bash
   curl http://localhost:3000/health
   # {"status":"ok","timestamp":"..."}
   ```

---

## Available npm Scripts

| Script | Description |
|---|---|
| `npm run dev` | Starts Express development server with `ts-node-dev` hot reload. |
| `npm run dev:worker` | Runs the standalone background worker and cron scheduler in dev mode. |
| `npm run build` | Compiles TypeScript (`tsc`), copies EJS views to `dist/views`, and builds Webpack production assets. |
| `npm run build:assets` | Runs Webpack production CSS minification and JS obfuscation into `public/obfuscated/`. |
| `npm start` | Starts the compiled web server (`node dist/app.js`). |
| `npm run start:worker` | Starts the compiled background worker (`node dist/worker.js`). |
| `npm run db:deploy:init` | Creates database if absent, runs all migrations, cleans demo tables, and seeds plans + Super Admin. |
| `npm run db:migrate` | Runs base schema and all 29 incremental PostgreSQL migrations idempotently. |
| `npm run db:migrate:jobs` | Ensures background queue and scheduler tables exist. |
| `npm run db:seed` | Seeds development demo organization, users, clients, projects, and billing records. |
| `npm run db:clean` | Resets transactional data and restores baseline plans and Super Admin. |
| `npm run pm2:start` | Launches `pm-erp-saas` (cluster) and `pm-erp-worker` (fork) via `ecosystem.config.js`. |
| `npm run pm2:restart` | Restarts PM2 processes with production environment. |
| `npm run pm2:stop` | Stops PM2 processes. |
| `npm run pm2:logs` | Streams PM2 application logs. |
| `npm test` | Executes the full Jest test suite. |

---

## API and Webhook Overview

The platform exposes **265+ HTTP routes and endpoints** across public, webhook, tenant, workspace, and Super Admin surfaces. Highlights include:

- **External Webhooks (CSRF-exempt, authenticated via HMAC or 192-bit tokens)**:
  - Safaricom Daraja STK & C2B: `/api/payments/stk/callback`, `/api/payments/c2b/:webhookToken/{validate,confirm}`, `/api/payments/doc-unlock/stk-callback`, `/api/payments/subscription/stk-callback`, `/api/payments/platform/c2b/:webhookToken/{validate,confirm}`
  - Paystack Billing (`x-paystack-signature` HMAC-SHA512): `POST /api/payments/platform/paystack/webhook`
  - Meta WhatsApp Cloud API (`hub.verify_token` / `x-hub-signature-256`): `GET`/`POST /api/webhooks/whatsapp/{platform,tenant}/:webhookToken`
- **Key Interactive JSON, Public Preference & Export APIs**:
  - Platform Status & Health (`/health`, `/platform-status`, `/admin/maintenance/health`), Public Email Preferences & Broadcast Tracking (`/e/p/:token`, `/e/u/:token*`, `/e/o/:token.gif`, `/e/c/:token`), Client Payment Portal (`/pay/:token/*`), Calendar & Google Sync (`/calendar/api/events`, `/calendar/feed/:token`, `/calendar/integrations/*`), Gantt Scheduling & 8-Format Export (`/projects/:id/tasks/:taskId/schedule`, `/projects/:id/gantt/export`), Project Assets Register & Bulk CSV/XLSX/PDF Transfer (`/assets/*`), Quotable Project Costs & Expense Plans (`/expenses/quotable`, `/expenses/plans/*`), Document Preview Metadata (`/projects/:id/documents/:docId/preview-data`), Invoice/Quotation Unlocks & Async Dispatch (`/invoices/:id/*`), Notifications, Email Settings & FCM Devices (`/notifications/*`), Subscription & Saved Cards (`/subscription/*`), Gateway/eTIMS/SMS Tests (`/settings/*`), and Admin Queue, Maintenance, Broadcast & Analytics APIs (`/admin/queue*`, `/admin/maintenance/*`, `/admin/broadcasts/*`, `/admin/analytics/export`).

For exact request schemas, headers, validation rules, status codes, and response examples, see [`docs/API_Documentation.md`](docs/API_Documentation.md), [`docs/API_Documentation.docx`](docs/API_Documentation.docx), or [`docs/API_Documentation.pdf`](docs/API_Documentation.pdf).

### Rebuilding Documentation

Edit any Markdown file in `docs/` (`API_Documentation.md`, `System_Manual.md`, or `System_Architecture_and_Design_Blueprint.md`), then regenerate Word (`.docx`), PDF (`.pdf`), and diagram PNGs and run the automated zero-emoji and integrity audit:

```bash
docs/tools/build.sh            # Rebuild all documents and run audit
docs/tools/build.sh --diagrams # Also re-render docs/tools/diagrams/*.svg to PNG
```

---

## Production Deployment and Scaling

1. **Create `.env.production` (`chmod 600`)** from `.env.example` with unique production secrets, `APP_URL=https://...`, and `STRICT_SECURITY_CHECKS=true`.
2. **Initialize / migrate database and build:**
   ```bash
   npm ci
   npm run db:migrate
   npm run build
   npm test
   ```
3. **Start or zero-downtime reload with PM2:**
   ```bash
   npm run pm2:start
   # Subsequent deploys:
   pm2 reload ecosystem.config.js --env production
   ```
   `ecosystem.config.js` runs `pm-erp-saas` in cluster mode (`START_EMBEDDED_WORKER=false`) alongside a dedicated `pm-erp-worker` fork process handling all 6 queues (`email`, `messaging`, `notifications`, `scheduled`, `sms`, `broadcast`) and 10 scheduled cron jobs.
4. **Apply 3-Layer Scaling and Edge Protection** (see [`deploy/README.md`](deploy/README.md)):
   - **Nginx**: `sudo bash deploy/nginx/apply-nginx.sh` (Cloudflare real-IP restoration, TLS, per-IP rate limits with webhook exemptions).
   - **Cloudflare Edge**: `CLOUDFLARE_API_TOKEN=... node deploy/cloudflare/apply-rate-limits.js --zone <domain> --plan free --apply`.
   - **PgBouncer**: `sudo bash deploy/pgbouncer/setup-pgbouncer.sh` (point `DATABASE_URL` to `:6432` while keeping `DATABASE_DIRECT_URL` on PostgreSQL `:5432` for worker `LISTEN`).

---

## Security and Quality Verification

- **Encryption at Rest**: AES-256-GCM (`enc:v1`) encrypts all tenant and platform payment keys, SMTP passwords, WhatsApp tokens, SMS credentials, eTIMS CMC keys, and Google Calendar OAuth tokens.
- **Defense in Depth**: Helmet CSP (`scriptSrcAttr: ["'none'"]`), Fetch Metadata + Origin CSRF protection (`crossSiteRequestGuard`), PostgreSQL-backed cluster rate limiting (including workspace `fileImport` and `dataExport` caps), magic-byte upload verification (`verifyUpload`) and zip-bomb/macro-safe spreadsheet parsing (`spreadsheetImport.ts`), startup secret strength validation (`src/config/securityChecks.ts`), DNS/IP SSRF blocking for custom SMS HTTP gateways, and offline-locked headless Chrome PDF rendering.
- **Automated Verification**: Run `npm test` to verify models-only SQL boundaries, zero inline JS/CSS across all EJS views, Webpack obfuscation integrity, magic-byte file signatures, safe spreadsheet import parsing, expense period calculations, tax calculations, webhooks, collaboration permissions, SMS outbox behavior, platform maintenance lockdown, email preferences/suppressions, and platform/tenant credential isolation.

---

## License

ISC -- Free Style Code Technologies.
