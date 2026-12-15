# PM & ERP SaaS -- HTTP and Webhook API Documentation

## 1. Overview and Architecture

PM & ERP SaaS (`pm-erp-saas` v1.0.0) is a multi-tenant Project Management, Invoicing, Recurring Billing, Accounting, and ERP platform built on Node.js, TypeScript, Express 5, EJS, and PostgreSQL. The HTTP layer exposes four distinct interface surfaces on a single origin:

- **Server-to-Server Webhooks (`/api/payments/*`, `/subscription/mpesa-callback`, `/api/webhooks/whatsapp/*`)**: Public callback endpoints for Safaricom M-Pesa Daraja (STK Push and C2B Paybill/Till), Paystack card billing, and Meta WhatsApp Business Cloud API.
- **JSON / AJAX Endpoints**: Interactive JSON APIs powering the public client payment portal (`/pay/:token/*`), calendar and Google Calendar sync (`/calendar/api/events`, `/calendar/integrations/*`), Gantt task scheduling and document preview metadata (`/projects/:id/*`), quotable project expense lookup (`/expenses/quotable`), Pay-Per-Document unlocking and asynchronous reminder/receipt dispatch (`/invoices/:id/*`, `/quotations/:id/*`), subscription checkout and saved card vault (`/subscription/*`), in-app, email-preference, and Web Push notifications (`/notifications/*`), workspace gateway/eTIMS/SMS test and registration tools (`/settings/*`), Help Centre search index (`/docs/search-index.json`), analytics consent (`/analytics/consent`), health and live maintenance status monitoring (`/health`, `/platform-status`), and Super Admin queue, broadcast, platform maintenance, and live health operations (`/admin/*`).
- **File, Document, and Export Streams**: Binary endpoints delivering branded Invoice, Quotation, and Receipt PDFs, 8-format Gantt exports (`pdf`, `png`, `jpeg`, `svg`, `xlsx`, `csv`, `json`, `mspdi`), Project Assets register exports (`csv`, `xlsx`, `pdf`) and import templates (`/assets/import/template`), RFC 5545 `.ics` calendar feeds and downloads, project document previews and downloads, broadcast recipient CSV exports, and platform analytics exports (`csv`, `xlsx`, `pdf`).
- **Server-Rendered Web Application Routes**: Session-authenticated EJS views and form-submission mutation endpoints (returning HTTP `302` redirects with flash messages) across tenant modules, the external shared workspace (`/workspace`, `/invite`), and the Super Admin console (`/admin`).

<!-- DIAGRAM:diagram_api_pipeline|Figure 1: HTTP Request, Security Middleware, Rate Limiting, and Routing Pipeline -->

### 1.1 Base URL, Protocols, and Payload Limits

| Property | Specification |
|---|---|
| Base URL | Configured via `APP_URL` (e.g., `https://projects.example.com`; default local `http://localhost:3000`) |
| Transport | HTTPS (TLS 1.2 / 1.3, HTTP/2) behind Nginx and Cloudflare in production; `app.set('trust proxy', 1)` |
| Supported Request Content Types | `application/json`, `application/x-www-form-urlencoded`, `multipart/form-data` |
| JSON and Form Body Limit | `10 MB` (`express.json` preserves raw request bytes on `req.rawBody` for HMAC webhook verification) |
| File Upload Limits (Multer Memory Storage + Magic-Byte Verification) | `5 MB` for company logos (`image` profile: PNG, JPG, JPEG, WebP, SVG); `15 MB` (or `MAX_FILE_SIZE`) for project documents and payment proofs (`document` profile: PDF, Word, Excel, CSV, TXT, ZIP, Images); `5 MB` single-file cap for bulk data imports (`spreadsheet` profile: `.csv` / `.xlsx`, max 5,000 rows, 60 MB unzipped cap, macro-free). All uploads run post-Multer magic-byte content verification (`verifyUpload`) against `src/utils/fileSignature.ts`. |
| Nginx Origin Body Ceiling | `50 MB` (`client_max_body_size 50M`) |
| Compression and CORS | Gzip/Brotli via `compression()`; CORS locked to `APP_URL` with `credentials: true` |

### 1.2 Shared Query Parameters and Global Conventions

All paginated list endpoints (`GET /projects`, `/assets`, `/clients`, `/invoices`, `/quotations`, `/expenses`, `/accounting`, `/team`, `/maintenance`, `/audit-logs`, `/admin/tenants`, `/admin/broadcasts`, `/admin/maintenance`, `/admin/error-logs`) share the standard pagination parser (`extractPaginationParams`):

| Query Parameter | Type | Default | Description |
|---|---|---|---|
| `page` | integer (>= 1) | `1` | One-indexed page number. |
| `limit` | integer (1..100) | `10` (`15`/`20`/`25` on selected pages) | Maximum rows returned per page. |
| `q` or `search` | string | empty | Case-insensitive keyword search (`q` takes precedence over `search`). |
| `startDate` or `from` | string (`YYYY-MM-DD`) | none | Inclusive lower date filter. |
| `endDate` or `to` | string (`YYYY-MM-DD`) | none | Inclusive upper date filter. |
| `status` | string | none | Status enum filter where applicable. |
| `category` | string | none | Category enum filter (expenses). |
| `currency` | `KES` or `USD` | Geo-detected | Global display pricing override (`pricingCurrencyMiddleware`); sets 30-day `pmerp_pricing_currency` cookie and `Vary: CF-IPCountry`. |
| `tenantId` | UUID string | none | `SUPER_ADMIN` only: overrides active operational tenant context on `resolveTenant` routes. |

---

## 2. Authentication, Sessions, Multi-Tenancy, and RBAC

### 2.1 Session Cookie Architecture

Interactive routes authenticate using server-side PostgreSQL sessions (`connect-pg-simple` writing to table `user_sessions`).

| Cookie / Setting | Value |
|---|---|
| Cookie Name | `pmerp.sid` |
| Attributes | `HttpOnly`, `SameSite=Lax`, `Secure` when `NODE_ENV=production` |
| Default Lifetime | `SESSION_MAX_AGE` (default `86400000` ms / 24 hours) |
| Unauthenticated Behavior (`requireAuth`) | Saves `req.session.returnTo = req.originalUrl`, flashes error, and returns `302 /auth/login`. Inactive or deleted users have their session destroyed immediately. |
| Session Fixation Defense | Login, registration, Google OAuth callback, and invite signup call `req.session.regenerate()` before persisting `userId`, `tenantId`, and `role`. |

### 2.2 Multi-Tenancy Resolution and Subscription Enforcement (`resolveTenant`)

Every tenant-scoped router runs `requireAuth` followed by `resolveTenant`, which enforces strict row-level tenant isolation and billing mode gating:

- **`SUPER_ADMIN` Users**: Bypass tenant restrictions and subscription gates. Can inspect any organization via `?tenantId=<uuid>` or `req.session.activeTenantId` (defaulting to the first active tenant).
- **External Invited Guests (`users.tenant_id IS NULL`)**: Accounts created from `/invite/:token/register` do not belong to an organization; `resolveTenant` automatically redirects requests to `/workspace` (or `/workspace/projects/:id` when requesting `/projects/:id`).
- **Suspended Tenants (`tenants.is_active = false` and not exempt)**: Session is destroyed and the user is redirected to `/auth/login`.
- **Pay-Per-Document Mode (`billing_mode = 'PAY_PER_DOC'`)**: Permits only `/dashboard`, `/invoices`, `/quotations`, `/clients`, `/settings`, `/profile`, `/subscription`, and `/auth`. Requests to other modules redirect (`302`) to `/subscription`.
- **Expired or Cancelled Subscriptions (Read-Only Grace Mode)**: Permits viewing existing records (`GET`/`HEAD` excluding `/new`, `/create`, `/edit`, `/add`), `/subscription/*`, `/auth/*`, `/profile/*`, and Pay-Per-Document invoice/quotation creation and unlock flows (when `payPerDocEnabled` is true). All other write operations or form loads are blocked:
  - For XHR / `Accept: application/json` / JSON body requests: HTTP `402 Payment Required` with:
    ```json
    {
      "success": false,
      "subscriptionExpired": true,
      "redirectUrl": "/subscription/pay?from=create",
      "message": "Your subscription has expired (...). Your workspace is currently in view-only mode."
    }
    ```
  - For browser HTML requests: flashes warning and returns `302 /subscription/pay?from=create`.
- **Whitelisted Tenants (`tenants.subscription_exempt = true`)**: Exempt from expiry, read-only enforcement, storage limits, and platform messaging quotas. Non-`SUPER_ADMIN` users of exempt tenants are redirected away from `/subscription` to `/dashboard`.

### 2.3 Role-Based Access Control (RBAC) and Module Permissions

Six roles exist in a numeric hierarchy: `SUPER_ADMIN (100)` > `TENANT_OWNER (90)` > `PROJECT_MANAGER (70)` > `ACCOUNTANT (60)` > `TEAM_MEMBER (30)` > `CLIENT_PORTAL (10)`.

Guards evaluate either `requireRole(...roles)`, `requireSuperAdmin`, or `requireModuleAccess(module, 'view' | 'manage')`. `SUPER_ADMIN` and `TENANT_OWNER` always hold `manage` across all 11 workspace modules. Other users inherit their role's default permissions merged with per-user JSONB overrides stored in `users.permissions`:

| Module | `TENANT_OWNER` | `PROJECT_MANAGER` | `ACCOUNTANT` | `TEAM_MEMBER` | `CLIENT_PORTAL` |
|---|---|---|---|---|---|
| `projects` | `manage` | `manage` | `view` | `view` | `view` (writes blocked) |
| `calendar` | `manage` | `manage` | `view` | `view` | `none` |
| `maintenance` | `manage` | `manage` | `view` | `none` | `none` |
| `quotations` | `manage` | `manage` | `manage` | `none` | `none` |
| `invoices` | `manage` | `view` | `manage` | `none` | `view` |
| `expenses` | `manage` | `manage` | `manage` | `none` | `none` |
| `accounting` | `manage` | `none` | `manage` | `none` | `none` |
| `team` | `manage` | `manage` | `none` | `none` | `none` |
| `clients` | `manage` | `manage` | `manage` | `none` | `none` |
| `settings` | `manage` | `none` | `none` | `none` | `none` |
| `audit_logs` | `manage` | `none` | `none` | `none` | `none` |

Users also carry `projectScope` (`ALL` or `ASSIGNED`). `TEAM_MEMBER` and `CLIENT_PORTAL` default to `ASSIGNED`, restricting queries on projects, tasks, expenses, maintenance, calendar, invoices, and quotations to records tied to projects where the user is assigned.

> **SECURITY:** Sensitive workspace gateway credentials (Daraja, Card, SMTP, Meta WhatsApp, eTIMS, SMS) and subscription billing controls enforce an additional `TENANT_OWNER`-only check inside controllers. `SUPER_ADMIN` requests to tenant credential mutation/test endpoints return `403` and direct administrators to `/admin/*` to enforce platform/tenant credential isolation.

---

## 3. Security Controls, CSRF Protection, and Rate Limiting

### 3.1 Cross-Site Request Forgery Guard (`crossSiteRequestGuard`)

All non-`GET`, non-`HEAD`, non-`OPTIONS` requests outside exempt prefixes (`/api/`, `/subscription/mpesa-callback`) are verified via Fetch Metadata and Origin rules:

1. If `Sec-Fetch-Site` is present, only `same-origin`, `none`, or `same-site` accompanied by a trusted `Origin` are permitted.
2. If `Sec-Fetch-Site` is absent and `Origin` is present, `Origin` must match `APP_URL`, `TRUSTED_ORIGINS`, or the request's own `protocol://host`.
3. Non-browser server/CLI clients sending neither header are allowed (they cannot ride browser session cookies).
4. Blocked requests receive HTTP `403`: JSON `{ "success": false, "message": "Request blocked: it did not come from this application." }` for XHR/JSON `Accept`, or `text/plain`.

### 3.2 Multi-Layer Rate Limiting

Application rate limiters attach `RateLimit-Limit` and `RateLimit-Remaining` on every request and return `429 Too Many Requests` with `Retry-After` (in seconds) when exceeded. Database-backed limiters store SHA-256 hashed keys in the PostgreSQL `UNLOGGED` table `rate_limit_buckets` so limits are enforced consistently across all PM2 web cluster instances and fail open on transient database outages.

| Layer / Limiter | Scope / Key | Window | Max Requests | Exempt / Notes |
|---|---|---|---|---|
| Cloudflare Edge (`apply-rate-limits.js`) | Per visitor IP | 10 s (Auth: 60 s Pro+) | 150 (Auth: 15) | Excludes `/api/*` and `/subscription/mpesa-callback` |
| Nginx `pmerp_req` | Per real visitor IP | 1 s (burst 60) | 20 req/s | Excludes `/api/*` and `/subscription/mpesa-callback` |
| Nginx `pmerp_auth` | Per real IP on `/auth/login`, `/auth/register` | 60 s (burst 10) | 20 req/min | POST submissions only |
| Nginx `pmerp_conn` | Concurrent open connections per IP | Live | 60 conns | Returns 429 |
| App `globalWrites` (memory) | Per IP on non-GET/HEAD/OPTIONS | 60 s | `240` (`RATE_LIMIT_WRITES_PER_MIN`) | Skips `/api/*` |
| App `loginByIp` (PostgreSQL) | Per IP on `POST /auth/login` | 15 min | 30 | HTML flashes + `302 /auth/login`; JSON returns `429` |
| App `loginByAccount` (PostgreSQL) | Per lowercased `body.email` on `POST /auth/login` | 15 min | 10 | Reset upon successful login |
| App `register` (PostgreSQL) | Per IP on `POST /auth/register` | 60 min | 10 | HTML flashes + `302 /auth/register` |
| App `inviteSignup` (PostgreSQL) | Per IP on `POST /invite/:token/register` | 60 min | 10 | HTML flashes + `302 /invite/:token` |
| App `paymentInitiation` (PostgreSQL) | Per IP on STK / PayPal / Paystack / C2B verify | 10 min | 15 | Protects phones from STK prompt bombing |
| App `outboundMessaging` (PostgreSQL) | Per `tenantId` (fallback `userId` / IP) | 60 s | `30` (`RATE_LIMIT_MESSAGES_PER_MIN`) | Reminders, receipts, tests, invite resends |
| App `fileImport` (PostgreSQL) | Per `tenantId` (fallback `userId` / IP) | 10 min | `20` (`RATE_LIMIT_IMPORTS_PER_10MIN`) | Spreadsheet upload & parsing (`POST /assets/import`) |
| App `dataExport` (PostgreSQL) | Per `tenantId` (fallback `userId` / IP) | 10 min | `40` (`RATE_LIMIT_EXPORTS_PER_10MIN`) | Bulk table exports (`GET /assets/export`) |
| WhatsApp Webhook Verify (memory) | Per IP on `GET /api/webhooks/whatsapp/*` | 60 s | 30 | Returns `429 { "error": "Too many requests" }` |
| WhatsApp Webhook Event (memory) | Per IP on `POST /api/webhooks/whatsapp/*` | 60 s | 300 | Returns `429 { "error": "Too many requests" }` |

### 3.3 Platform Maintenance Lockdown Guard (`platformMaintenance`)

A global middleware (`src/middleware/platformMaintenance.ts`) runs before every route, exposing the live maintenance banner state to templates (cached per process for `MAINTENANCE_CACHE_TTL_MS`, default `15000` ms, while re-evaluating start/end timestamps against the live clock on every call). When an active maintenance window has **Halt all edits** (`lockWrites = true`) enabled, all non-`SUPER_ADMIN` requests matching either condition are blocked:

- Any non-`GET`, non-`HEAD`, non-`OPTIONS` request whose path is NOT on the allowlist: `/auth/login`, `/auth/logout`, `/api/*`, `/subscription/mpesa-callback`, `/e/*`, `/analytics/consent`, and `/notifications/*`.
- Any `GET`/`HEAD`/`OPTIONS` request to create/edit form pages ending in `/new`, `/create`, or `/edit` (outside `/auth/*` and `/docs*`).

Blocked responses include `Retry-After` (seconds until window end, min 60s), `X-Platform-Maintenance: 1`, and `Cache-Control: no-store`:
- For XHR / `Accept: application/json` / JSON requests: HTTP `503 Service Unavailable` with `{ "success": false, "maintenance": true, "message": "Platform maintenance is underway until ..." }`.
- For browser HTML requests: flashes a warning and returns `303 See Other` to a safe previous page or `/dashboard`.

### 3.4 SEO and Cache Headers

Private application prefixes (`/dashboard`, `/admin`, `/projects`, `/clients`, `/invoices`, `/quotations`, `/expenses`, `/assets`, `/accounting`, `/team`, `/maintenance`, `/calendar`, `/settings`, `/profile`, `/subscription`, `/audit-logs`, `/notifications`, `/workspace`, `/invite`, `/pay`, `/e`, `/api`, `/uploads`, `/auth/google`, `/auth/logout`, `/health`) automatically receive `X-Robots-Tag: noindex, nofollow`. Credential views, webhook rotation responses, notification feeds, and file exports also emit `Cache-Control: no-store` and `X-Content-Type-Options: nosniff`.

---

## 4. Error Handling and Standard HTTP Status Codes

| Status Code | Meaning | Standard JSON Payload Shape |
|---|---|---|
| `200 OK` | Request succeeded synchronously | Endpoint-specific JSON (typically `{ "success": true, ... }`) or binary/HTML body |
| `201 Created` | Resource created (`POST /calendar/events`) | `{ "success": true, "event": { ... }, "message": "..." }` |
| `202 Accepted` | Background job queued or live payment awaiting provider callback | `{ "success": true, "queued": true, "message": "..." }` or `{ "success": false, "pending": true, "message": "..." }` |
| `302 Found` | Form submission completed or authentication/billing redirect | `Location` header + session flash message (`success`, `error`, `info`, `warning`) |
| `303 See Other` | Post/Redirect/Get after email preference save (`POST /e/p/:token`) or maintenance lockdown HTML redirect | `Location` header (+ flash warning during maintenance) |
| `400 Bad Request` | Malformed parameters, missing required field, or provider error | `{ "success": false, "message": "..." }` or `{ "error": "..." }` |
| `401 Unauthorized` | Missing session or invalid webhook HMAC signature | `{ "success": false, "message": "Authentication required" }` or `{ "received": false, "error": "Invalid webhook signature" }` |
| `402 Payment Required` | Subscription expired/restricted on write API, or saved card declined | `{ "success": false, "subscriptionExpired": true, "redirectUrl": "/subscription/pay?from=create", "message": "..." }` |
| `403 Forbidden` | RBAC permission denied, owner-only check failed, or CSRF guard triggered | `{ "error": "Access denied", "message": "..." }` or `{ "success": false, "message": "..." }` |
| `404 Not Found` | Resource or webhook token not found | `{ "error": "Resource not found" }` or `{ "success": false, "message": "..." }` |
| `409 Conflict` | Duplicate transaction code or C2B transaction already reconciled elsewhere | `{ "success": false, "statusCode": 409, "message": "..." }` |
| `422 Unprocessable Entity` | Zod validation error or KRA eTIMS validation rejection | `{ "error": "Validation failed", "details": ["field: message"] }` |
| `429 Too Many Requests` | Rate limit exceeded (accompanied by `Retry-After` header) | `{ "success": false, "message": "Too many requests..." }` |
| `500 Internal Server Error` | Unhandled server exception (logged to `error_logs` with diagnostic ID) | `{ "error": "...", "errorReference": "ERR-XXXX-XXXX" }` |
| `502 Bad Gateway` | Upstream payment gateway (Paystack / PayPal) request failed | `{ "success": false, "message": "..." }` |
| `503 Service Unavailable` | Platform maintenance write lockdown (`maintenance: true`, `Retry-After`, `X-Platform-Maintenance: 1`), PayPal client auth error (`code: "PAYPAL_AUTH_ERROR"`), or headless browser unavailable for Gantt raster export | `{ "success": false, "maintenance"?: true, "code"?: "...", "message": "..." }` |

Every unhandled error routed to `globalErrorHandler` generates a unique diagnostic identifier (`ERR-<base36-timestamp>-<random>`), writes structured logs, and asynchronously persists the request context, status code, user/tenant IDs, and stack trace to PostgreSQL table `error_logs` (viewable at `/admin/error-logs`). In production (`NODE_ENV=production`), `500` responses mask internal messages with `"An unexpected error occurred. Please try again later."`.

---

## 5. System Health, Analytics Consent, Marketing, Help Centre, and Public Broadcast Endpoints

### 5.1 Health Check, Platform Status, PWA Assets, and Cookie Consent

| Method | Path | Response Type | Description and Request/Response Contract |
|---|---|---|---|
| `GET` | `/health` | JSON | Liveness check. Returns `200 { "status": "ok", "timestamp": "<ISO-8601>" }`. |
| `GET` | `/platform-status` | JSON (`no-store`) | Live maintenance state polled by open pages during lockdowns so they unlock automatically when maintenance ends early. Returns `200 { "maintenance": bool, "lockdown": bool, "lockdownEndsAt": "<ISO-8601> \| null" }`. |
| `POST` | `/analytics/consent` | JSON | Records cookie consent. Body: `{ "choice": "accepted" \| "declined" }`. Sets `pm_cookie_consent` (365d) and either sets (`accepted`) or clears (`declined`) HttpOnly UUID cookie `pm_vid`. Returns `200 { "success": true, "choice": "..." }` or `400`. |
| `GET` | `/sw.js` | JavaScript | Progressive Web App Service Worker (`Cache-Control: no-cache, no-store, must-revalidate`, `Service-Worker-Allowed: /`; obfuscated in production). |
| `GET` | `/manifest.json` | JSON | PWA Web App Manifest (`application/manifest+json`, `Cache-Control: public, max-age=3600`). |

### 5.2 Public Marketing, SEO, and Help Centre Routes

| Method | Path | Response Type | Notes / Query Parameters |
|---|---|---|---|
| `GET` | `/` | HTML / `302` | Public landing page. Authenticated users redirect to `/dashboard` unless `?public=true` is passed. Supports `?currency=KES\|USD`. |
| `GET` | `/free-invoice-generator` | HTML | Public invoice generator landing page. |
| `GET` | `/free-quotation-generator` | HTML | Public quotation generator landing page. |
| `GET` | `/free-project-management` | HTML | Public project management landing page. |
| `GET` | `/pricing` | HTML | Public subscription and Pay-Per-Document pricing page (`?currency=KES\|USD`). |
| `GET` | `/privacy-policy` | HTML | Privacy policy page. |
| `GET` | `/terms-of-service` | HTML | Terms of service page. |
| `GET` | `/sitemap.xml` | XML | Dynamic XML sitemap (`Cache-Control: public, max-age=86400`) indexing marketing, legal, and all Help Centre categories/articles. |
| `GET` | `/robots.txt` | Text | Crawler directives disallowing private prefixes (`Cache-Control: public, max-age=86400`). |
| `GET` | `/docs` | HTML | Built-in Help Centre home (13 public categories including **Project assets**; signed-in `SUPER_ADMIN` users also see the restricted **Platform administration** category). Runs `optionalAuth` + `docsAudience` (`Vary: Cookie`; `Cache-Control: private, no-store` for `SUPER_ADMIN`). |
| `GET` | `/docs/search` | HTML | Help Centre search page (`?q=<string>`, max 100 chars; `noindex, follow`; includes restricted admin articles only for `SUPER_ADMIN`). |
| `GET` | `/docs/search-index.json` | JSON | Client-side search index (`X-Robots-Tag: noindex`). Public requests return public articles (`Cache-Control: public, max-age=3600`); signed-in `SUPER_ADMIN` requests passing `?scope=admin` receive the expanded index including restricted guides (`Cache-Control: private, no-store`). Shape: array of `{ t, u, d, c, k, h, x }`. |
| `GET` | `/docs/:category` | HTML | Category article index (`404` if unknown slug or if restricted category `/docs/platform-admin` is requested by non-`SUPER_ADMIN`; restricted pages emit `private, no-store` and `noindex, nofollow`). |
| `GET` | `/docs/:category/:article` | HTML | Rendered Help Centre article (`404` if unknown or restricted for non-`SUPER_ADMIN`; restricted articles omit JSON-LD FAQ schema and emit `private, no-store` + `noindex, nofollow`). |

### 5.3 Public Email Broadcast Tracking, Unsubscribe, and Email Preferences (`/e`)

No login required; all responses carry `X-Robots-Tag: noindex, nofollow` and `Cache-Control: no-store`. Optional email streams (`PLATFORM_UPDATES`, `PROJECT_INVITES`) carry a stateless HMAC-SHA256 preference token (`/e/p/:token`) signed with `EMAIL_LINK_SECRET` (fallback `BROADCAST_LINK_SECRET`, then `SESSION_SECRET`) plus RFC 2369 / RFC 8058 `List-Unsubscribe` and `List-Unsubscribe-Post: List-Unsubscribe=One-Click` headers. Mandatory billing streams (`ACCOUNT`, `ORG`) and maintenance notices (`mandatory: true`) are always delivered without an unsubscribe link; platform billing emails sent to users not subscribed to product updates include a subtle **"Get product updates"** consent link pointing to `/e/p/:token` (explicit opt-in recorded in `email_consents`).

| Method | Path | Auth / Verification | Response | Description |
|---|---|---|---|---|
| `GET` | `/e/o/:file` | Recipient token (`:token.gif`) | `200 image/gif` (42-byte 1x1 GIF) | Asynchronously increments broadcast open tracking for `:token`. |
| `GET` | `/e/c/:token` | Query `u` (`https?://`), `s` (32-char hex HMAC-SHA256 of `token\|url` via `BROADCAST_LINK_SECRET \|\| SESSION_SECRET`, `timingSafeEqual`) | `302 <u URL>` or `400 HTML` | Verifies signature, logs link click, and redirects to destination URL. |
| `GET` | `/e/u/:token` | Broadcast recipient token | `200 HTML` or `404 HTML` | Displays broadcast unsubscribe confirmation form (plus option to stop optional emails or resubscribe; notes that billing emails and maintenance notices are always sent). |
| `POST` | `/e/u/:token` | Broadcast recipient token; supports RFC 8058 body `'List-Unsubscribe': 'One-Click'` | `200 text/plain ("Unsubscribed")`, `200 HTML`, or `404 HTML` | Unsubscribes recipient from platform updates (`email_unsubscribes`). |
| `POST` | `/e/u/:token/resubscribe` | Broadcast recipient token | `200 HTML` or `404 HTML` | Records explicit product-updates consent (`email_consents`) and re-enables platform update broadcasts for the recipient. |
| `POST` | `/e/u/:token/all` | Broadcast recipient token | `200 HTML` or `404 HTML` | Unsubscribes recipient from platform updates AND adds an `ALL` suppression in `email_suppressions`, stopping all optional emails (product updates and project invitations); billing emails and maintenance notices remain mandatory. |
| `GET` | `/e/p/:token` | Stateless HMAC-SHA256 token (`base64url(email\nstream\ntenantId).<32-char sig>`, verified via `timingSafeEqual`); Query: `done?` (`stream`\|`all`\|`resubscribe-stream`\|`resubscribe-all`\|`subscribe-updates`\|`unsubscribe-updates`) | `200 HTML`, `404 HTML`, or `500 HTML` | Displays email preference controls for optional streams (`PLATFORM_UPDATES`, `PROJECT_INVITES`), product-updates consent confirmation, and stopping or resuming optional emails. |
| `POST` | `/e/p/:token` | Stateless HMAC-SHA256 token; Body: `action?` (`stream`\|`all`\|`resubscribe-stream`\|`resubscribe-all`\|`subscribe-updates`\|`unsubscribe-updates`, default `stream`) OR RFC 8058 `'List-Unsubscribe': 'One-Click'` | `200 text/plain ("Unsubscribed")` (RFC 8058), `303 /e/p/:token?done=<action>`, `404 HTML`, or `500 HTML` | Persists the recipient's opt-out, resubscribe, or product-updates consent choice in `email_suppressions`, `email_unsubscribes`, and `email_consents`. Mandatory streams (`ACCOUNT`, `ORG`) cannot be disabled. |

---

## 6. External Webhooks Reference (Server-to-Server)

All webhook endpoints under `/api/` are exempt from `crossSiteRequestGuard` and `limiters.globalWrites` and authenticate using provider-specific cryptographic signatures, high-entropy URL tokens, or server-side transaction verification.

<!-- DIAGRAM:diagram_webhook_flow|Figure 2: External Webhook Authentication, Verification, and Reconciliation Flow -->

### 6.1 Safaricom M-Pesa Daraja Webhooks

> **IMPORTANT:** Safaricom rejects C2B registration URLs containing the reserved word `mpesa`. Always register the primary `/api/payments/c2b/...` and `/api/payments/platform/c2b/...` paths. Legacy `/mpesa/` aliases remain active for backward compatibility.

| Method | Path (and Legacy Aliases) | Purpose | Verification Mechanism | Response Contract |
|---|---|---|---|---|
| `POST` | `/api/payments/stk/callback` (alias: `/api/payments/mpesa/callback`) | Tenant invoice STK Push settlement | Matches `Body.stkCallback.CheckoutRequestID` against existing `PENDING` row in `payments` | Always `200 { "ResultCode": 0, "ResultDesc": "Accepted" }` |
| `POST` | `/api/payments/c2b/:webhookToken/validate` (alias: `/api/payments/mpesa/c2b/:webhookToken/validation`) | Tenant C2B pre-payment validation | Looks up tenant by 192-bit `:webhookToken` (`len >= 16`) + `daraja_c2b_enabled = true` | `200 { "ResultCode": 0, "ResultDesc": "Accepted" }`; invalid token/disabled -> `{ "ResultCode": "C2B00016", "ResultDesc": "Rejected" }`; `Cancelled` mode + unmatched `BillRefNumber` -> `{ "ResultCode": "C2B00012", "ResultDesc": "Invalid Account Number" }` |
| `POST` | `/api/payments/c2b/:webhookToken/confirm` (alias: `/api/payments/mpesa/c2b/:webhookToken/confirmation`) | Tenant C2B payment confirmation and auto-reconciliation | Looks up tenant by `:webhookToken` + `daraja_c2b_enabled = true`; idempotent insert by `(tenant_id, TransID)`; auto-matches `BillRefNumber` (exact/normalized) or unambiguous Till `(amount + 9-digit phone tail)` | Always `200 { "ResultCode": 0, "ResultDesc": "Accepted" }` |
| `POST` | `/api/payments/doc-unlock/stk-callback` (alias: `/api/payments/doc-unlock/mpesa-callback`) | Pay-Per-Document unlock STK callback | Matches `CheckoutRequestID` against `PENDING` row in `document_unlock_payments`; on `ResultCode === 0` unlocks invoice/quotation and settles reserved Platform SMS charges; on failure releases SMS reservation | Always `200 { "ResultCode": 0, "ResultDesc": "Accepted" }` |
| `POST` | `/api/payments/subscription/stk-callback` (aliases: `/api/payments/subscription/mpesa-callback`, `/subscription/mpesa-callback`) | Platform subscription STK callback | Matches `CheckoutRequestID` to unpaid `subscription_invoices` row; settles plan and queues confirmation email | Always `200 { "ResultCode": 0, "ResultDesc": "Accepted" }` |
| `POST` | `/api/payments/platform/c2b/:webhookToken/validate` (alias: `/api/payments/platform/mpesa/c2b/:webhookToken/validation`) | Platform C2B validation | `crypto.timingSafeEqual` against `platform_payment_settings.mpesa_c2b_webhook_token` + `mpesa_c2b_enabled = true`; in `Cancelled` mode validates against unpaid subscription invoices and locked documents | `200` with `ResultCode` `0`, `C2B00012`, or `C2B00016` |
| `POST` | `/api/payments/platform/c2b/:webhookToken/confirm` (alias: `/api/payments/platform/mpesa/c2b/:webhookToken/confirmation`) | Platform C2B confirmation | `timingSafeEqual` on `:webhookToken`; idempotently logs in `platform_mpesa_c2b_transactions`; matches unpaid `SUB-INV-*` (`TransAmount >= total - 1`) or locked `INV-*`/`QUO-*` (`TransAmount >= required - 0.5`) | Always `200 { "ResultCode": 0, "ResultDesc": "Accepted" }` |

**Sample Safaricom STK Push Callback Payload:**

```json
{
  "Body": {
    "stkCallback": {
      "MerchantRequestID": "29115-34620561-1",
      "CheckoutRequestID": "ws_CO_15122026091522123456",
      "ResultCode": 0,
      "ResultDesc": "The service request is processed successfully.",
      "CallbackMetadata": {
        "Item": [
          { "Name": "Amount", "Value": 1500 },
          { "Name": "MpesaReceiptNumber", "Value": "UL158X9P2Q" },
          { "Name": "PhoneNumber", "Value": 254712345678 }
        ]
      }
    }
  }
}
```

**Sample Safaricom C2B Confirmation Payload:**

```json
{
  "TransactionType": "Pay Bill",
  "TransID": "UL159K7M3R",
  "TransTime": "20261215092045",
  "TransAmount": "25000.00",
  "BusinessShortCode": "600987",
  "BillRefNumber": "INV-2026-0042",
  "InvoiceNumber": "",
  "MSISDN": "254712345678",
  "FirstName": "JANE",
  "MiddleName": "",
  "LastName": "DOE"
}
```

### 6.2 Paystack Billing Webhook

- **Endpoint:** `POST /api/payments/platform/paystack/webhook`
- **Authentication:** Mandatory `x-paystack-signature` HTTP header containing lowercase hex `HMAC-SHA512(platformSettings.cardSecretKey, req.rawBody)` verified using `crypto.timingSafeEqual`. Placeholder keys and missing raw bodies are rejected.
- **Handled Events:**
  - `charge.success`: Executes server-side `GET https://api.paystack.co/transaction/verify/:reference`, validates metadata (`tenantId`, `invoiceId`, `cardId`, `chargeType`, `purpose`, `saveCard`, `setAsDefault`, `autoRefund`), stores reusable card authorization token, settles subscription invoice or auto-refunds card verification hold.
  - `charge.failed`: Records failure details and gateway decline reason in `subscription_card_charge_attempts` and `tenant_subscriptions.last_billing_error`.
- **Responses:**
  - Invalid/missing signature: `401 { "received": false, "error": "Invalid webhook signature" }`
  - Valid signature: `200 { "received": true }`

### 6.3 Meta WhatsApp Business Cloud API Webhooks

Protected by dedicated per-IP rate limiters (`30 req/min` on GET verification, `300 req/min` on POST events).

| Method | Path | Scope | Authentication / Verification | Responses |
|---|---|---|---|---|
| `GET` | `/api/webhooks/whatsapp/platform/:webhookToken` | Platform shared Meta app | `:webhookToken` (`/^[a-f0-9]{32,128}$/i`) + `hub.verify_token` compared via SHA-256 `timingSafeEqual`; requires `hub.mode=subscribe` and valid `hub.challenge` (`/^[a-zA-Z0-9._-]{1,256}$/`) | `200 text/plain` (echoes `hub.challenge`, `nosniff`, `no-store`); `400` (`Invalid challenge`); `403` (`Forbidden`); `429` |
| `POST` | `/api/webhooks/whatsapp/platform/:webhookToken` | Platform delivery statuses | `:webhookToken` (`timingSafeEqual`); when `platformWhatsappAppSecretEnc` is configured, **enforces** `x-hub-signature-256` (`sha256=<HMAC-SHA256(appSecret, rawBody)>`). Processes up to 50 entries x 50 changes x 200 items, updating `notification_usage_logs` (`SENT`, `DELIVERED`, `READ`, `FAILED`) | `200 { "received": true }`; `401 { "received": false, "error": "Invalid webhook signature" }`; `404 { "received": false }`; `429` |
| `GET` | `/api/webhooks/whatsapp/tenant/:webhookToken` | Tenant custom Meta app | Looks up active tenant by `:webhookToken` + SHA-256 `timingSafeEqual` on decrypted `tenant.whatsappVerifyTokenEnc` | Same as platform verify (`200` challenge, `400`, `403`, `429`) |
| `POST` | `/api/webhooks/whatsapp/tenant/:webhookToken` | Tenant delivery statuses | Active tenant lookup by `:webhookToken` + optional enforced `x-hub-signature-256` against decrypted `tenant.whatsappAppSecretEnc`. Updates delivery logs strictly scoped to `(providerMode='TENANT_CUSTOM', tenantId=tenant.id)` | `200 { "received": true }`, `401`, `404`, `429` |

---

## 7. Authentication and User Profile Endpoints (`/auth`, `/profile`)

### 7.1 Authentication Routes (`/auth`)

| Method | Path | Middleware | Request Query / Body Fields | Response / Behavior |
|---|---|---|---|---|
| `GET` | `/auth/login` | `redirectIfAuth` | None | `200 HTML` login form (`302 /dashboard` if already signed in). |
| `POST` | `/auth/login` | `redirectIfAuth`, `limiters.loginByIp` (30/15m), `limiters.loginByAccount` (10/15m) | Zod `loginSchema`: `email` (email, required), `password` (string >= 1, required). | Constant-time bcrypt check. On success: resets account limiter, regenerates session, logs `AuditAction.LOGIN`, `302 <returnTo \|\| /dashboard>`. On failure: flashes error, `302 /auth/login`. |
| `GET` | `/auth/google` | `redirectIfAuth` | Query: `mode` (`'pay_per_doc'` or default `'subscription'`). | Generates PKCE S256 verifier + 10-min `session.googleOAuth` state and redirects (`302`) to Google OAuth 2.0 consent screen (or `302 /auth/login` if unconfigured). |
| `GET` | `/auth/google/callback` | Global | Query: `state`, `code`, `error?`. | Timing-safe state check, exchanges PKCE code, logs in existing user or provisions new Google workspace (30-day trial or Pay-Per-Doc). Redirects to `/invite/*` (if `returnTo`), `/invoices/new` (new Pay-Per-Doc), or `/dashboard`. |
| `GET` | `/auth/register` | `redirectIfAuth` | Query: `plan?` (plan slug/tier/`pay_per_doc`), `currency?`. | `200 HTML` registration form. |
| `POST` | `/auth/register` | `redirectIfAuth`, `limiters.register` (10/hr/IP) | Zod `registerSchema`: `companyName` (>= 2, req), `email` (email, req), `password` (>= 8, req), `confirmPassword` (must match, req), `firstName` (>= 1, req), `lastName` (>= 1, req), `phone?`, `planId?` (UUID or `'pay_per_doc'`), `billingCycle?` (`'monthly'` \| `'annual'`, default `'monthly'`). | Creates tenant, `TENANT_OWNER`, and 30-day trial (or Pay-Per-Doc mode). Regenerates session, `302 /invoices/new` (Pay-Per-Doc) or `302 /dashboard`; errors flash + `302 /auth/register`. |
| `POST` | `/auth/logout` | Global | None | Records `AuditAction.LOGOUT`, destroys session, clears `pmerp.sid`, `302 /auth/login`. |

### 7.2 User Profile Routes (`/profile`)

All `/profile` routes require `requireAuth` only (no `resolveTenant`), allowing `SUPER_ADMIN` and external workspace invitees to manage their own accounts.

| Method | Path | Validation / Request Body Fields | Response / Behavior |
|---|---|---|---|
| `GET` | `/profile` | None | `200 HTML` personal profile page (`302 /auth/login` if unauthenticated). |
| `POST` | `/profile/contact` | Zod `updateProfileSchema`: `firstName` (1..100, req), `lastName` (1..100, req), `phone?` (<= 50), `mpesaNumber?` (<= 50). | Updates contact info, logs `AuditAction.UPDATE` (`USER`), `302 /profile`. |
| `POST` | `/profile/password` | Zod `changePasswordSchema`: `currentPassword` (>= 1, req), `newPassword` (8..128, req), `confirmPassword` (must equal `newPassword`, req). | Verifies current password via bcrypt, saves bcrypt-12 hash, logs `AuditAction.UPDATE`, `302 /profile`. |

---

## 8. Public Client Payment Portal API (`/pay/:token`)

Unauthenticated client-facing billing portal identified by `invoices.public_token`. All routes return `X-Robots-Tag: noindex, nofollow`, strip all tenant secret credentials before rendering, and return `404` when an invoice is locked under Pay-Per-Document mode (`requires_doc_payment = true` and `doc_payment_status != 'PAID'`).

| Method | Path | Rate Limiter | Response Type | Request Parameters / Body | Success & Error Responses |
|---|---|---|---|---|---|
| `GET` | `/pay/:token` | Global | HTML | Path: `token` | `200 HTML` branded invoice payment portal; `404 HTML` if invalid or locked. |
| `GET` | `/pay/:token/invoice` | Global | PDF Download | Path: `token` (<= 128 chars) | `200 application/pdf` (`attachment; filename="Invoice-<num>.pdf"`, `nosniff`, `private, no-store`); `404 text/plain`. |
| `POST` | `/pay/:token/mpesa-stk` | `paymentInitiation` (15/10m/IP) | JSON | Body: `phoneNumber?` (falls back to `client_phone`, normalized `254...`), `amount?` (defaults to `balance_due \|\| total_amount`, >= 1) | `200 { success: true, checkoutRequestId, phoneNumber, amount, message }` (or `200 { success: false, message: "Invoice is already settled in full." }`); `400`, `404`, `429`, `500`. |
| `POST` | `/pay/:token/verify-c2b` | `paymentInitiation` | JSON | Body: `mpesaCode?` or `transactionRef?` (8..20 uppercase alnum) | Reconciles strictly against verified `mpesa_c2b_transactions`. `200 { success: true, message, receiptNumber, amount, invoiceStatus }`; `400` (bad code), `403` (C2B disabled), `404` (not received yet), `409` (already matched to another invoice), `500`. |
| `GET` | `/pay/:token/status` | Global | JSON | Path: `token` (triggers live Daraja STK Query fallback if latest STK payment is `PENDING`) | `200 { success: true, invoiceStatus, isPaid, balanceDue, amountPaid, paymentStatus, receiptNumber }`; `404`, `500`. |
| `POST` | `/pay/:token/confirm` | `paymentInitiation` | JSON | Body: `paymentMethod?` (`'MPESA_STK' \| 'MPESA_C2B' \| 'CARD'`, default `'MPESA_STK'`), `transactionRef?`, `amount?`, `phoneNumber?` | `MPESA_C2B` delegates to C2B code verification; live `MPESA_STK` runs live STK query (`200` settled or `202 { success: false, message: "Awaiting Safaricom M-Pesa confirmation..." }`); sandbox STK or `CARD` reconciles (`200 { success: true, message, receiptNumber, invoiceNumber, amount }`). |
| `GET` | `/pay/:token/receipt` | Global | PDF Inline | Path: `token` | Consolidated final settlement receipt if balance <= 0.01, else latest completed payment receipt (`200 application/pdf`, `inline; filename="Receipt-<num>.pdf"`, `nosniff`); `400` (no completed payment), `404`. |
| `GET` | `/pay/:token/payments/:paymentId/receipt` | Global | PDF Inline | Path: `token`, `paymentId` (UUID) | Individual payment receipt PDF (`200 application/pdf`); `404` if missing or not `COMPLETED`. |

**Sample `GET /pay/:token/status` Response (`200 OK`):**

```json
{
  "success": true,
  "invoiceStatus": "PARTIALLY_PAID",
  "isPaid": false,
  "balanceDue": 12500,
  "amountPaid": 12500,
  "paymentStatus": "COMPLETED",
  "receiptNumber": "REC-2026-0018"
}
```

---

## 9. Dashboard, Clients, and Team Management (`/dashboard`, `/clients`, `/team`)

All routes below apply `requireAuth` and `resolveTenant`.

### 9.1 Dashboard (`/dashboard`)

| Method | Path | Access | Response | Notes |
|---|---|---|---|---|
| `GET` | `/dashboard` | Any authenticated tenant user or `SUPER_ADMIN` | `200 HTML` | Renders `pages/dashboard/super-admin` for `SUPER_ADMIN` (platform KPIs and recent tenants) or `pages/dashboard/index` for tenant users (projects, invoices, revenue, tasks). Optional `?tenantId=<uuid>` for `SUPER_ADMIN`. |

### 9.2 Clients (`/clients`)

| Method | Path | Permission | Query / Request Body Fields | Response |
|---|---|---|---|---|
| `GET` | `/clients` | `clients: view` | Standard pagination (`page`, `limit`, `q`/`search`, `startDate`/`from`, `endDate`/`to`) | `200 HTML` client directory. |
| `GET` | `/clients/new` | `clients: manage` | None | `200 HTML` create client form. |
| `POST` | `/clients/new` | `clients: manage` | `name` (req), `contactPerson?`, `email?` (lowercased), `phone?`, `address?`, `city?`, `country?` (default `'Kenya'`), `kraPin?` (uppercased), `notes?` | `302 /clients` (success) or `302 /clients/new` (validation error). |
| `GET` | `/clients/:id/edit` | `clients: manage` | Path: `id` (UUID) | `200 HTML` edit form (including client-issued equipment list and unlinked pending asset matches) or `302 /clients` if not found. |
| `POST` | `/clients/:id/edit` | `clients: manage` | Same as create + `isActive?` (`'true' \| true \| '1'`); validates email format if non-empty | Updates client (trigger `trg_clients_link_assets` auto-links matching pending client assets by email, phone, KRA PIN, or unique name); `302 /clients` or `302 /clients/:id/edit`. |
| `POST` | `/clients/:id/toggle-status` | `clients: manage` | Path: `id` | Flips `is_active` preserving billing history; `302 /clients`. |

### 9.3 Team Management (`/team`)

Blocked in `PAY_PER_DOC` billing mode.

| Method | Path | Permission | Query / Request Body Fields | Response |
|---|---|---|---|---|
| `GET` | `/team` | `team: view` | Standard pagination + `role?` (`UserRole` enum) | `200 HTML` team list. |
| `GET` | `/team/new` | `team: manage` | Checks plan `maxUsers` limit | `200 HTML` form (assignable roles: `PROJECT_MANAGER`, `ACCOUNTANT`, `TEAM_MEMBER`, `CLIENT_PORTAL`) or `302 /team` if user limit reached. |
| `POST` | `/team/new` | `team: manage` | `firstName` (req), `lastName` (req), `email` (req, globally unique), `password` (req), `phone?`, `role?` (default `'TEAM_MEMBER'`), `hourlyRate?`, `mpesaNumber?`, `projectScope?` (`'ALL' \| 'ASSIGNED'`, default `'ALL'`), `permissions?` (object mapping 11 module keys to `'none' \| 'view' \| 'manage'`) | Creates user, logs `AuditAction.CREATE` (`user`), `302 /team` (or `302 /team/new` on error). |
| `GET` | `/team/:id/edit` | `team: manage` | Path: `id` (user UUID) | `200 HTML` edit form or `302 /team`. |
| `POST` | `/team/:id/edit` | `team: manage` | `firstName` (req), `lastName` (req), `phone?`, `role?`, `hourlyRate?`, `mpesaNumber?`, `projectScope?`, `isActive?`, `permissions?` (11 module keys) | Updates member & permissions, logs `AuditAction.UPDATE` (`user_permissions`), `302 /team`. |
| `POST` | `/team/:id/toggle-status` | `team: manage` | Path: `id` | Flips `isActive` (blocks self-deactivation), logs `AuditAction.UPDATE` (`user_status`), `302 /team`. |

---

## 10. Projects, Tasks, Gantt Chart, and Shared Workspace (`/projects`, `/invite`, `/workspace`)

### 10.1 Projects, Tasks, Gantt Exports, Documents, and Collaboration (`/projects`)

Router middleware on all 25 routes: `requireAuth`, `resolveTenant`, and `blockClientWrites` (blocks non-`GET` requests from `CLIENT_PORTAL` users without `projects: manage`, returning `403 { "error": "Access denied", "message": "Clients cannot modify projects." }` for XHR/JSON or `302 /workspace`). Blocked in `PAY_PER_DOC` mode.

| Method | Path | Permission / Extra Middleware | Type | Request Parameters / Body | Response / Behavior |
|---|---|---|---|---|---|
| `GET` | `/projects` | `projects: view` | HTML | Pagination + `status?` (`ProjectStatus`) | `200 HTML` project list (scoped to assigned projects if `projectScope='ASSIGNED'`). |
| `GET` | `/projects/new` | `projects: manage` | HTML | None | `200 HTML` form (checks plan `maxProjects` limit -> `302 /projects` if full). |
| `POST` | `/projects/new` | `projects: manage` | Redirect | `name` (req), `code` (req, unique per tenant), `clientId?`, `description?`, `budget?`, `startDate?`, `endDate?`, `status?` (default `'PLANNING'`), optional invite fields: `teamInviteEmails?` (<= 20), `teamInviteRole?`, `inviteClient?`, `clientInviteEmail?` | `302 /projects/:newId` (or `#access` if invites sent); `302 /projects/new` on validation error. |
| `GET` | `/projects/:id` | `projects: view` | HTML / `302` | Path: `id` | `200 HTML` 9-tab project detail (including **Assets** tab); redirects `302 /workspace/projects/:id` for `CLIENT` or external `MEMBER` access. |
| `GET` | `/projects/:id/edit` | `projects: manage` | HTML | Path: `id` | `200 HTML` edit form or `302 /projects`. |
| `POST` | `/projects/:id/edit` | `projects: manage` | Redirect | `name` (req), `code` (req), `clientId?`, `description?`, `budget?` (>= 0), `startDate?`, `endDate?` (>= `startDate`), `status?` | `302 /projects/:id` or `302 /projects/:id/edit`. |
| `POST` | `/projects/:id/delete` | `projects: manage` | Redirect | Path: `id` | Deletes project and redirects `302 /projects`. |
| `POST` | `/projects/:id/tasks` | `projects: view` (service checks `canMutateTasks`) | Redirect | `title` (req), `description?`, `assignedToId?`, `priority?` (`TaskPriority`, default `'MEDIUM'`), `estimatedHours?`, `startDate?`, `dueDate?` (>= `startDate`), `dependsOnTaskId?`, `progressPct?` (0..100, default `0`) | Creates task, queues `notify.taskAssigned`, `302 /projects/:id`. |
| `POST` | `/projects/:id/tasks/:taskId/edit` | `projects: view` (`canMutateTasks`) | Redirect | `title` (req), `description?`, `assignedToId?`, `priority?`, `status?` (`TaskStatus`), `startDate?`, `dueDate?`, `estimatedHours?`, `actualHours?`, `progressPct?` (auto-100 on `COMPLETED`), `dependsOnTaskId?` (rejects self and circular chains) | Updates task; `302 /projects/:id`. |
| `POST` | `/projects/:id/tasks/:taskId/status` | `projects: view` (`canMutateTasks`) | Dual JSON / Redirect | Body: `{ "status": "TODO" \| "IN_PROGRESS" \| "IN_REVIEW" \| "COMPLETED" \| "BLOCKED" }` | JSON (XHR/Accept JSON): `200 { "success": true, "task": { ... } }`; `400`/`401`/`403`/`404`/`500`. HTML: `302 /projects/:id`. |
| `POST` | `/projects/:id/tasks/:taskId/schedule` | `projects: view` (`canMutateTasks`) | **JSON** | Partial body (only present keys modified): `startDate?`, `dueDate?`, `progressPct?` (0..100), `dependsOnTaskId?` (rejects cycles) | `200 { "success": true, "task": { id, title, status, priority, startDate, dueDate, progressPct, dependsOnTaskId } }`; `400`/`401`/`403`/`404`/`500`. |
| `POST` | `/projects/:id/tasks/:taskId/delete` | `projects: manage` | Redirect | Path: `id`, `taskId` | Deletes task; `302 /projects/:id`. |
| `GET` | `/projects/:id/gantt/export` | `projects: view` | **File Download** | Query: `format` (`pdf`\|`png`\|`jpeg`\|`svg`\|`xlsx`\|`csv`\|`json`\|`mspdi`, default `pdf`), `zoom` (`day`\|`week`\|`month`\|`quarter`), `status` (`ALL`\|`ACTIVE`\|`COMPLETED`\|`OVERDUE`\|`BLOCKED`), `assignee` (`ALL`\|`UNASSIGNED`\|`<userId>`), `q` (<= 200), `deps` (`'0'` hides arrows), `tz` (-900..900), `paper` (`auto`\|`a4`\|`a3`\|`letter`\|`fit`) | `200` binary attachment (`Cache-Control: no-store`, `X-Content-Type-Options: nosniff`); errors: `400`/`401`/`404`/`503`/`500` `{ "success": false, "error": "..." }`. |
| `POST` | `/projects/:id/documents` | `projects: view`, `uploadDocument.single('document')` (<= 15 MB), `verifyUpload('document')` | Redirect | Multipart: `document` (file, req), `documentName?` | Magic-byte checks buffer, uploads to R2 (or local fallback), enforces plan storage quota, `302 /projects/:id`. |
| `GET` | `/projects/:id/documents/:docId/preview` | `projects: view` | Inline Stream | Path: `id`, `docId` | Magic-byte validated inline PDF/image/text stream with restrictive CSP (`default-src 'none'` for images/text, `sandbox` for SVG) or attachment fallback; `401`/`403`/`404` text. |
| `GET` | `/projects/:id/documents/:docId/preview-data` | `projects: view` | **JSON** | Path: `id`, `docId` | `200` structured preview metadata (see JSON contract below); `401`/`403`/`404`. |
| `GET` | `/projects/:id/documents/:docId/download` | `projects: view` | File Download | Path: `id`, `docId` | `200 application/octet-stream` attachment (`nosniff`, `private, no-store`). |
| `POST` | `/projects/:id/documents/:docId/delete` | `projects: manage` | Redirect | Path: `id`, `docId` | Deletes object & DB record; `302 /projects/:id`. |
| `POST` | `/projects/:id/members` | `projects: manage` | Redirect | `userId` (req, same tenant), `roleInProject?` (aliases `role`, `projectRole`, default `'Contributor'`), `rateType?` (default `'hourly'`), `rate?` | Assigns internal member; `302 /projects/:id`. |
| `POST` | `/projects/:id/members/:memberId/delete` | `projects: manage` | Redirect | Path: `id`, `memberId`; Body: `returnTab?` (`'access'` -> `#access`) | Removes member; `302 /projects/:id[#access]`. |
| `POST` | `/projects/:id/invites` | `projects: manage` | Redirect | `emails` (string or string[], <= 20 emails, req), `accessRole?` (`'CLIENT' \| 'MEMBER'`, default `'MEMBER'`), `roleInProject?` (<= 100), `message?` (<= 1000), `linkOnly?` (`'on'` skips email) | Creates 14-day SHA-256 hashed invites & queues invite emails; `302 /projects/:id#access`. |
| `POST` | `/projects/:id/invites/:inviteId/resend` | `projects: manage`, `limiters.outboundMessaging` | Redirect | Path: `id`, `inviteId` | Re-queues invite email; `302 /projects/:id#access`. |
| `POST` | `/projects/:id/invites/:inviteId/revoke` | `projects: manage` | Redirect | Path: `id`, `inviteId` | Revokes pending invite; `302 /projects/:id#access`. |
| `POST` | `/projects/:id/feedback/:feedbackId/respond` | `projects: manage` | Redirect | `decision` (`'ACCEPTED' \| 'DECLINED'`, req), `response?` (<= 5000) | Updates proposal status and notifies client; `302 /projects/:id#client`. |
| `POST` | `/projects/:id/feedback/mark-read` | `projects: manage` | Redirect | Path: `id` | Marks client notes/proposals read; `302 /projects/:id#client`. |

**Sample `GET /projects/:id/documents/:docId/preview-data` Response (`200 OK`):**

```json
{
  "fileName": "budget-q4.xlsx",
  "displayName": "Q4 Project Budget",
  "mimeType": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "fileSize": 48120,
  "previewUrl": "/projects/<id>/documents/<docId>/preview",
  "downloadUrl": "/projects/<id>/documents/<docId>/download",
  "kind": "spreadsheet",
  "sheets": [
    { "name": "Summary", "rows": [["Item", "Cost"], ["Materials", "150000"]], "totalRows": 2, "truncated": false }
  ]
}
```
*(Other `kind` variants: `pdf`, `image` with `isSvg`, `text` with `text` up to 512 KB and `truncated`, `docx` with `paragraphs[]`, `zip` with `entries[]` up to 200 items, and `unsupported` with `message`.)*

### 10.2 Project Invitations and Shared Workspace (`/invite`, `/workspace`)

No `resolveTenant` middleware is applied so invited external collaborators and guest accounts (`tenant_id = NULL`) operate seamlessly across shared projects.

| Method | Path | Middleware | Request Parameters / Body | Response / Behavior |
|---|---|---|---|---|
| `GET` | `/invite/:token` | `optionalAuth` | Path: `token` (20..200 chars, SHA-256 hashed for lookup) | `200 HTML` invitation preview (`state`: `VALID`, `NOT_FOUND`, `EXPIRED`, `REVOKED`, `ACCEPTED`, `DECLINED`, `UNAVAILABLE`). Stores `returnTo` if anonymous and `VALID`. |
| `POST` | `/invite/:token/accept` | `requireAuth` | Path: `token` (requires signed-in email match) | Grants membership, notifies inviter, `302 /projects/:id` (STAFF) or `/workspace/projects/:id` (external). |
| `POST` | `/invite/:token/decline` | `optionalAuth` | Path: `token` | Declines invite; `302 /workspace` (signed in) or `/auth/login` (anonymous). |
| `POST` | `/invite/:token/register` | `inviteSignupLimiter` (10/hr/IP) | `firstName` (<= 80, req), `lastName` (<= 80, req), `password` (>= 8, req), `confirmPassword` (must match, req) | Creates tenant-less guest user (`CLIENT_PORTAL` or `TEAM_MEMBER`), logs in, accepts invite, `302 /workspace/projects/:id`. |
| `GET` | `/workspace` | `requireAuth` | None | `200 HTML` shared projects hub and pending invitations. |
| `POST` | `/workspace/invites/:inviteId/respond` | `requireAuth` | Body: `decision?` (`'decline'` vs accept) | Accepts or declines pending invite from workspace hub; `302`. |
| `GET` | `/workspace/projects/:id` | `requireAuth` | Path: `id` | `200 HTML` shared project view (`CLIENT` or external `MEMBER`, including equipment issued on the project); `302 /projects/:id` if `STAFF`; `302 /workspace` if `NONE`. |
| `POST` | `/workspace/projects/:id/notes` | `requireAuth` (`CLIENT` access) | `body` (req, <= 5000), `taskId?` (optional milestone link) | Posts client note, notifies staff, `302 /workspace/projects/:id#feedback` (or `#milestones`). |
| `POST` | `/workspace/projects/:id/proposals` | `requireAuth` (`CLIENT` access) | `title` (req, <= 200), `body` (req, <= 5000), `taskId?` | Submits change proposal; `302 /workspace/projects/:id#feedback` (or `#milestones`). |
| `POST` | `/workspace/projects/:id/tasks/:taskId/status` | `requireAuth` (external `MEMBER` assigned to task) | `status` (`TaskStatus`, req) | Updates assigned task status; `302 /workspace/projects/:id#milestones`. |
| `GET` | `/workspace/projects/:id/documents/:docId/download` | `requireAuth` (`CLIENT` or `MEMBER` access) | Path: `id`, `docId` | `200 application/octet-stream` download (`nosniff`) or `302 /workspace/projects/:id#documents`. |

---

## 11. Invoices, Quotations, and Pay-Per-Document Unlock APIs (`/invoices`, `/quotations`)

All routes require `requireAuth` and `resolveTenant`. Allowed in `PAY_PER_DOC` billing mode; single-document creation, editing, and unlocking remain accessible even when a subscription is expired if platform `payPerDocEnabled` is active.

### 11.1 Shared Document Creation and Tax Fields

Both `POST /invoices/new`, `POST /invoices/:id/edit`, `POST /quotations/new`, and `POST /quotations/:id/edit` accept:

- **Recipient**: Existing `clientId` (UUID) OR standalone walk-in fields (`clientMode: 'new'`, `recipientName` / `newClientName` [req], `recipientEmail`, `recipientPhone`, `recipientAddress`, `recipientCity`, `recipientKraPin`, `saveClient`: `'true'|'on'|'1'`).
- **Optional Project**: `projectId` (UUID or `'__new__'` paired with `quickProjectName`).
- **Tax & Currency**: `currency` (ISO 4217 3-letter code), `saveAsDefaultCurrency`, `taxType` (`'VAT_16'` [aliases `'VAT'`, `'16'`], `'EXEMPT'` [alias `'ZERO_RATED'`], `'NON_VAT'` [aliases `'NONVAT'`, `'NON-VAT'`]) or legacy `includeVat`, `pricingMode` (`'EXCLUSIVE'` or `'INCLUSIVE'`).
- **Line Items**: Arrays (or single values) `itemDescriptions` (alias `itemDescription`, >= 1 non-empty required), `itemQuantities` (`itemQty`, default `1`), `itemUnitPrices` (`itemPrice`, default `0`).
- **Branding Templates**: `modern`, `corporate`, `classic`, `creative`, `executive`, `compact`, `minimal`, `bold`; custom hex color (`#RGB` or `#RRGGBB`).

### 11.2 Invoice Endpoints (`/invoices`)

| Method | Path | Permission / Extra Middleware | Type | Parameters / Request Body | Response / Behavior |
|---|---|---|---|---|---|
| `GET` | `/invoices` | `invoices: view` | HTML | Pagination + `status?` (`InvoiceStatus`) | `200 HTML` invoice ledger. |
| `GET` | `/invoices/new` | `invoices: manage` | HTML | Query: `projectId?` | `200 HTML` creation form. |
| `POST` | `/invoices/new` | `invoices: manage` | Redirect | Shared doc fields + `dueDate` (req), `invoiceNumber?`, `title?`, `notes?`, `terms?` | Creates invoice (triggers background KRA eTIMS if `ACTIVE` and KES). `302 /invoices/:id?unlock=1` (Pay-Per-Doc) or `/invoices/:id`. |
| `GET` | `/invoices/:id` | `invoices: view` | HTML | Path: `id`; Query: `unlock?` (`'1'` opens unlock modal) | `200 HTML` invoice view or `302 /invoices`. |
| `GET` | `/invoices/:id/edit` | `invoices: manage` | HTML | Path: `id` | `200 HTML` edit form. |
| `POST` | `/invoices/:id/edit` | `invoices: manage` | Redirect | Shared doc fields + `title?`, `dueDate?`, `terms?`, `notes?` | Updates invoice (`302 /quotations/:qId/edit` if originated from quotation, else `/invoices/:id`). |
| `POST` | `/invoices/:id/delete` | `invoices: manage` | Redirect | Path: `id` | Deletes invoice (restores source quotation if converted); `302 /invoices`. |
| `POST` | `/invoices/:id/customize` | `invoices: manage` | Dual JSON / Redirect | `template?`, `customColor?`, `title?`, `dueDate?`, `notes?`, `terms?` | JSON (XHR/Accept JSON): `200 { "success": true, "message": "Invoice customized successfully" }`. HTML: `302`. |
| `POST` | `/invoices/:id/toggle-vat` | `invoices: manage` | Redirect | `taxType?`, `pricingMode?`, `includeVat?` (toggles `VAT_16` <-> `EXEMPT` if omitted) | Recalculates totals; `302 /invoices/:id`. |
| `POST` | `/invoices/:id/status` | `invoices: manage` | Redirect | `status` (`InvoiceStatus`, req); optional when `'PAID'`: `hasFinalReceiptControl` (`'1'`), `sendFinalReceiptNow`, `finalReceiptChannel` (`'EMAIL'\|'WHATSAPP'\|'BOTH'`) | Updates status and optionally queues final receipt; `302 /invoices/:id`. |
| `GET` | `/invoices/:id/pdf` | `invoices: view` | PDF Inline | Query: `template?`, `color?` | `200 application/pdf` (`inline; filename="Invoice-<num>.pdf"`); redirects `?unlock=1` if locked. |
| `GET` | `/invoices/:id/receipt` | `invoices: view` | PDF Inline | Query: `template?`, `color?` | Consolidated full-settlement receipt PDF (`200 application/pdf`, `nosniff`). |
| `GET` | `/invoices/:id/payments/:paymentId/receipt` | `invoices: view` | PDF Inline | Path: `id`, `paymentId`; Query: `template?`, `color?` | Per-payment receipt PDF (`200 application/pdf`, `nosniff`). |
| `POST` | `/invoices/:id/send-receipt` | `invoices: manage`, `outboundMessaging` | **JSON** | Body: `channel?` (`EMAIL`\|`WHATSAPP`\|`BOTH`), `email?`, `phone?`, `template?`, `color?` | Queues `receipt.manual` job -> `202 { "success": true, "queued": true, "receiptNumber": "...", "message": "..." }`; `400`/`403`/`404`/`429`/`500`. |
| `POST` | `/invoices/:id/payments/:paymentId/send-receipt` | `invoices: manage`, `outboundMessaging` | **JSON** | Same optional body as above | Queues single-payment receipt -> `202 { "success": true, "queued": true, "receiptNumber": "...", "message": "..." }`; `400`/`403`/`404`/`429`/`500`. |
| `POST` | `/invoices/:id/payments/manual` | `invoices: manage`, `uploadDocument.single('proofDocument')`, `verifyUpload('document')` | Redirect | Multipart: `amount?` (> 0, default `balance_due`), `paymentMethod?` (`PaymentMethod`, default `'MANUAL'`), `referenceNumber?` (`transactionCode`), `notes?`, `paymentDate?`, `proofDocument?` (<= 15 MB, magic-byte verified), `hasReceiptSendControl?`, `sendReceiptNow?`, `receiptChannel?` | Records payment, updates balance/status, optionally queues receipt; `302 /invoices/:id`. |
| `POST` | `/invoices/:id/send-reminder` | `invoices: manage`, `outboundMessaging` | **JSON** | Body: `channel?` (`email`\|`whatsapp`\|`both`\|`sms`\|`none`, default `email`), `sms?` (bool), `smsConsent?` (bool, required for paid Platform SMS), `email?`, `phone?` | Queues `invoice.reminder` and/or `sms.send` -> `202 { "success": true, "queued": true, "message": "...", "sms"?: { attempted, queued, cost?, error?, needsConsent? } }`; `400`/`403`/`404`/`429`/`500`. |
| `POST` | `/invoices/:id/unlock/mpesa-stk` | `invoices: view`, `paymentInitiation` | **JSON** | Body: `{ "phoneNumber": "2547..." }` (req) | Initiates platform M-Pesa STK for unlock fee + reserved SMS charges -> `200 { "success": true, "alreadyPaid"?, "isSimulated"?, "checkoutRequestId"?, "amount"?, "message" }`; `400`/`401`/`404`/`429`/`500`. |
| `GET` | `/invoices/:id/unlock/status` | `invoices: view` | **JSON** | Path: `id` (runs live Daraja STK Query fallback when pending) | `200 { "success": true, "isPaid": bool, "status": "PAID"\|"PENDING"\|"FAILED"\|"NOT_FOUND", "receiptRef"?, "resultDesc"? }`. |
| `POST` | `/invoices/:id/unlock/confirm` | `invoices: view` | **JSON** | Body: `{ "mpesaCode"?: "UL15..." }` (required in production; optional in sandbox) | Verifies code against `platform_mpesa_c2b_transactions` -> `200 { "success": true, "isPaid": true, "receiptRef": "...", "message": "..." }`; `400`/`401`/`403`/`404`/`409`/`500`. |
| `POST` | `/invoices/:id/etims/retry` | `invoices: manage` | Redirect | Path: `id` | Re-submits KES invoice to KRA eTIMS OSCU `/saveTrnsSalesOsdc`; flashes result, `302 /invoices/:id`. |

### 11.3 Quotation Endpoints (`/quotations`)

| Method | Path | Permission / Extra Middleware | Type | Parameters / Request Body | Response / Behavior |
|---|---|---|---|---|---|
| `GET` | `/quotations` | `quotations: view` | HTML | Pagination + `status?` (`QuotationStatus`) | `200 HTML` quotations list. |
| `GET` | `/quotations/new` | `quotations: manage` | HTML | Query: `projectId?` | `200 HTML` create form. |
| `POST` | `/quotations/new` | `quotations: manage` | Redirect | Shared doc fields + `validUntil` (req), `quotationNumber?`, `title?`, `notes?`, `terms?`, `costRefs?` (comma/array of `expense:<id>` or `plan:<id>` refs imported from `GET /expenses/quotable`) | Creates quotation and records `quotation_cost_sources` links so quoted project costs are not offered twice; `302 /quotations/:id?unlock=1` (Pay-Per-Doc) or `/quotations/:id`. |
| `GET` | `/quotations/:id` | `quotations: view` | HTML | Path: `id`; Query: `unlock?` | `200 HTML` quotation detail. |
| `GET` | `/quotations/:id/pdf` | `quotations: view` | PDF Inline | Query: `template?`, `color?` | `200 application/pdf` (`inline; filename="Quotation-<num>.pdf"`); `403`/`404` text or redirect if locked. |
| `GET` | `/quotations/:id/edit` | `quotations: manage` | HTML | Path: `id` | `200 HTML` edit form. |
| `POST` | `/quotations/:id/edit` | `quotations: manage` | Redirect | Shared doc fields + `title?`, `validUntil?`, `terms?`, `notes?` | Updates quotation and automatically synchronizes any linked converted invoice; `302 /quotations/:id`. |
| `POST` | `/quotations/:id/update-tax` | `quotations: manage` | Redirect | `taxType?`, `pricingMode?`, `includeVat?` | Updates tax classification and syncs linked invoice; `302 /quotations/:id`. |
| `POST` | `/quotations/:id/convert` | `quotations: manage` | Redirect | Path: `id` | Converts quotation to a bidirectionally linked invoice (`CONVERTED`); `302 /invoices/:newId[?unlock=1]`. |
| `POST` | `/quotations/:id/delete` | `quotations: manage` | Redirect | Path: `id` | Deletes quotation (blocked if converted invoice still exists); `302 /quotations`. |
| `POST` | `/quotations/:id/unlock/mpesa-stk` | `quotations: view`, `paymentInitiation` | **JSON** | Body: `{ "phoneNumber": "2547..." }` (req) | Same JSON contract as `POST /invoices/:id/unlock/mpesa-stk`. |
| `GET` | `/quotations/:id/unlock/status` | `quotations: view` | **JSON** | Path: `id` | Same JSON contract as `GET /invoices/:id/unlock/status`. |
| `POST` | `/quotations/:id/unlock/confirm` | `quotations: view` | **JSON** | Body: `{ "mpesaCode"?: "..." }` | Same JSON contract as `POST /invoices/:id/unlock/confirm`. |

---

## 12. Recurring Maintenance, Expenses, Project Assets, Accounting, and Audit Logs

All modules below require `requireAuth` and `resolveTenant` and are blocked in `PAY_PER_DOC` mode.

### 12.1 Recurring Maintenance Schedules (`/maintenance`)

| Method | Path | Permission | Type | Parameters / Request Body | Response / Behavior |
|---|---|---|---|---|---|
| `GET` | `/maintenance` | `maintenance: view` | HTML | Pagination + `status?` (`ACTIVE`\|`PAUSED`\|`COMPLETED`\|`CANCELLED`) | `200 HTML` contracts and MRR summary. |
| `POST` | `/maintenance/new` | `maintenance: manage` | Redirect | `title` (<= 255, req), `clientId` (req), `chargeAmount` (>= 0, req), `startDate` or `nextDueDate` (req), `projectId?` (req if `ASSIGNED` scope), `frequency?` (`WEEKLY`\|`BIWEEKLY`\|`MONTHLY`\|`QUARTERLY`\|`BIANNUAL`\|`ANNUAL`\|`CUSTOM`, default `MONTHLY`), `intervalMonths` (1..120, req if `CUSTOM`), `taxType?`, `taxRate?`, `pricingMode?`, `endDate?` (>= `startDate`), `autoSendEmail?`, `autoSendWhatsapp?`, `generatePastInvoices?`, `notes?` | Creates contract (optionally back-generates accrued invoices); `302 /maintenance`. |
| `POST` | `/maintenance/run-billing` | `maintenance: manage` | Redirect | None | Manually executes recurring billing & reminder sweep; `302 /maintenance`. |
| `GET` | `/maintenance/:id/edit` | `maintenance: manage` | HTML | Path: `id` | `200 HTML` edit form. |
| `POST` | `/maintenance/:id/edit` | `maintenance: manage` | Redirect | Same fields as create + `status?`, `nextDueDate` (req), `notifyDaysBefore?` (0..365), `autoInvoice?` | Updates schedule, logs `AuditAction.UPDATE` (`MAINTENANCE_SCHEDULE`), `302 /maintenance`. |
| `GET` | `/maintenance/:id/invoices` | `maintenance: view` | **JSON** | Path: `id` | `200 { "success": true, "invoices": [{ id, invoice_number, title, status, due_date, issue_date, total_amount, amount_paid, balance_due, public_token, template, custom_color, client_name, email }] }`. |
| `POST` | `/maintenance/:id/generate-now` | `maintenance: manage` | Redirect | Path: `id` | Immediately generates next cycle invoice & dispatches notifications; `302 /maintenance`. |
| `POST` | `/maintenance/:id/toggle-status` | `maintenance: manage` | Redirect | Path: `id` | Toggles `ACTIVE` <-> `PAUSED`; `302 /maintenance`. |
| `POST` | `/maintenance/:id/delete` | `maintenance: manage` | Redirect | Path: `id` | Deletes schedule & logs `AuditAction.DELETE`; `302 /maintenance`. |

### 12.2 Expenses, Ongoing Cost Plans, Accounting, and Audit Logs (`/expenses`, `/accounting`, `/audit-logs`)

| Method | Path | Permission | Type | Query / Request Body Fields | Response / Behavior |
|---|---|---|---|---|---|
| `GET` | `/expenses` | `expenses: view` | HTML | Pagination + `category?` (`ExpenseCategory`), `expenseType?` (`ExpenseType`), `paymentStatus?` (`PAID`\|`UNPAID`), `projectId?` | `200 HTML` expenses ledger and active/ended ongoing cost plans (project-scoped for `ASSIGNED` users). |
| `POST` | `/expenses/new` | `expenses: manage` | Redirect | `description` (req), `category?`, `expenseType?` (`PURCHASE`\|`SERVICE`\|`RENTAL_HIRE`\|`ASSET_USAGE`\|`OTHER`), `billingBasis?` (`ONE_OFF`\|`PER_HOUR`\|`PER_DAY`\|`PER_WEEK`\|`PER_MONTH`\|`PER_YEAR`), `amount?` (one-off gross), `unitRate?` + `quantity?` (rate-based), `vatAmount?` / `vatRate?`, `expenseDate?`, `periodStart?`, `periodEnd?`, `paymentStatus?` (`PAID`\|`UNPAID`), `paidDate?`, `projectId?`, `assetId?`, `vendor?`, `referenceNo?`, `billable?`, `includeInQuotation?`, `markupPercent?` (0..1000), `isOngoing?` (creates `expense_plans` row and accrues completed periods), `startDate?`, `endDate?`, `units?`, `notes?` | Records a single dated expense or creates an ongoing cost plan (`EXPENSE` / `EXPENSE_PLAN` audit); `302 /expenses`. |
| `GET` | `/expenses/quotable` | `quotations: manage` | **JSON** | Query: `projectId` (UUID, req) | Returns unquoted billable expenses & ongoing plans flagged `include_in_quotation = true` for the new-quotation form: `200 { "lines": [{ ref, description, quantity, unitPrice, sourceKind, markupPercent, ... }] }`; `403`/`404 { "lines": [] }`. |
| `GET` | `/expenses/:id/edit` | `expenses: manage` | HTML | Path: `id` | `200 HTML` edit expense form. |
| `POST` | `/expenses/:id/edit` | `expenses: manage` | Redirect | Same single-expense fields as `POST /expenses/new` | Updates expense, logs `AuditAction.UPDATE` (`EXPENSE`), `302 /expenses`. |
| `POST` | `/expenses/:id/paid` | `expenses: manage` | Redirect | Path: `id`; Body: `paidDate?` (`YYYY-MM-DD`, defaults today) | Marks `UNPAID` expense as `PAID`, logs `AuditAction.UPDATE`, `302 /expenses`. |
| `POST` | `/expenses/:id/delete` | `expenses: manage` | Redirect | Path: `id` | Deletes expense, logs `AuditAction.DELETE`, `302 /expenses`. |
| `GET` | `/expenses/plans/:id/edit` | `expenses: manage` | HTML | Path: `id` (expense plan UUID) | `200 HTML` edit ongoing cost plan form. |
| `POST` | `/expenses/plans/:id/edit` | `expenses: manage` | Redirect | Plan fields (`description`, `category`, `expenseType`, `billingBasis`, `unitRate`, `units`, `vatRate`, `startDate`, `endDate?`, `vendor?`, `billable?`, `includeInQuotation?`, `markupPercent?`, `notes?`); once periods are posted, rate/basis/startDate are locked | Updates plan, accrues newly completed periods, logs `AuditAction.UPDATE` (`EXPENSE_PLAN`), `302 /expenses`. |
| `POST` | `/expenses/plans/:id/end` | `expenses: manage` | Redirect | Path: `id`; Body: `endDate?` (`YYYY-MM-DD`, defaults today) | Sets end date on active ongoing cost plan and posts final completed period(s); `302 /expenses`. |
| `POST` | `/expenses/plans/:id/delete` | `expenses: manage` | Redirect | Path: `id` | Cancels plan (preserving already posted expenses) or deletes plan if zero periods posted; `302 /expenses`. |
| `GET` | `/accounting` | `accounting: view` | HTML | Pagination (`page`, `limit`, `q`/`search`, `startDate`/`from`, `endDate`/`to`) | `200 HTML` accounting dashboard (Cash Collected, Total Invoiced, Receivables, Operating Margin, Channel Breakdown, Output vs Input VAT Position). |
| `GET` | `/audit-logs` | `audit_logs: view` | HTML | Pagination (default `limit=20`) + `action?` (`AuditAction` enum) + `tenantId?` (`SUPER_ADMIN` only) | `200 HTML` workspace audit log. |

### 12.3 Project Assets Register, Custody, and Bulk Import/Export (`/assets`)

Router middleware on all 18 routes: `requireAuth`, `resolveTenant` (blocked in `PAY_PER_DOC`), and `blockClientPortal` (redirects `CLIENT_PORTAL` accounts to `/workspace`). Permissions inherit the `projects` module (`projects: view` / `projects: manage`, except `/assets/link-client/:clientId` which requires `clients: manage`). Users with `ASSIGNED` project scope only see and manage assets on their assigned projects.

| Method | Path | Permission / Extra Middleware | Type | Query / Request Body Fields | Response / Behavior |
|---|---|---|---|---|---|
| `GET` | `/assets` | `projects: view` | HTML | Pagination (default `limit=20`) + `ownership?` (`TENANT`\|`CLIENT`), `status?` (`AssetStatus`), `projectId?`, `clientId?`, `label?` | `200 HTML` asset register with summary cards (Total, In Use, Client Equipment Held, Client Not in System). |
| `GET` | `/assets/new` | `projects: manage` | HTML | Query: `projectId?`, `clientId?`, `ownership?` | `200 HTML` create asset form. |
| `POST` | `/assets/new` | `projects: manage` | Redirect | `name` (req), `assetTag?` (auto-generates `AST-0001` if blank, unique/tenant), `serialNumber?` (unique/tenant), `modelName?`, `manufacturer?`, `category?`, `labels?` (<= 20), `description?`, `ownership` (`TENANT`\|`CLIENT`), `clientId?` or `pendingClientName`/`Email`/`Phone`/`KraPin`, `receivedFrom?`, `receivedDate?`, `receivedCondition?` (`AssetCondition`), `expectedReturnDate?`, `receivedNotes?`, `purchaseDate?`, `purchaseCost?`, `supplier?`, `projectId?`, `assignedUserId?`, optional `recordExpense` + expense fields | Saves asset, creates initial assignment row if assigned, optionally posts linked project expense, logs `AuditAction.CREATE` (`ASSET`), `302 /assets/:id`. |
| `GET` | `/assets/:id` | `projects: view` | HTML | Path: `id` | `200 HTML` asset detail, custody history (`asset_assignments`), and linked expenses. |
| `GET` | `/assets/:id/edit` | `projects: manage` | HTML | Path: `id` | `200 HTML` edit asset form. |
| `POST` | `/assets/:id/edit` | `projects: manage` | Redirect | Asset fields (status editable across manual statuses `AVAILABLE`, `UNDER_MAINTENANCE`, `RETIRED`, `LOST_DAMAGED`) | Updates asset, logs `AuditAction.UPDATE` (`ASSET`), `302 /assets/:id`. |
| `POST` | `/assets/:id/assign` | `projects: manage` | Redirect | `projectId?`, `assignedUserId?`, `assignedFrom?` (`YYYY-MM-DD`), `conditionOut?` (`AssetCondition`), `notes?`, `returnTo?` (same-site regex validated) | Checks out asset (`status='ASSIGNED'`), creates open `asset_assignments` row; `302`. |
| `POST` | `/assets/:id/release` | `projects: manage` | Redirect | `assignedTo?` (`YYYY-MM-DD`), `conditionIn?` (`AssetCondition`), `notes?`, `returnTo?` | Closes open assignment, returns status to `AVAILABLE`; `302`. |
| `POST` | `/assets/:id/return` | `projects: manage` | Redirect | `returnedDate?`, `returnedTo?`, `returnedCondition?` (`AssetCondition`), `returnedNotes?`, `returnTo?` | Marks client-issued asset `RETURNED_TO_CLIENT` and closes open assignment; `302`. |
| `POST` | `/assets/:id/delete` | `projects: manage` | Redirect | Path: `id` | Deletes asset, logs `AuditAction.DELETE` (`ASSET`), `302 /assets`. |
| `GET` | `/assets/export` | `projects: view`, `limiters.dataExport` | **File Download** | Query: `format` (`csv`\|`xlsx`\|`pdf`, default `csv`), `q?`, `ownership?`, `status?`, `projectId?`, `clientId?`, `label?` | Logs `AuditAction.EXPORT` (`ASSET`), returns binary attachment (`Cache-Control: private, no-store`, `nosniff`). Headers match import template for round-trip editing. |
| `GET` | `/assets/import/template` | `projects: manage` | **File Download** | Query: `format` (`csv`\|`xlsx`, default `csv`) | Downloads 22-column blank/sample asset import template (`nosniff`). |
| `GET` | `/assets/import` | `projects: manage` | HTML | None | `200 HTML` bulk spreadsheet import upload page. |
| `POST` | `/assets/import` | `projects: manage`, `limiters.fileImport`, `uploadSpreadsheet('file')`, `verifyUpload('spreadsheet')` | Redirect | Multipart: `file` (`.csv` or `.xlsx`, <= 5 MB, <= 5,000 rows, zip-bomb & macro-checked), `onDuplicate` (`skip`\|`update`, default `skip`), `autoTag` (`on`\|`true`\|`1`) | Parses and validates rows into `asset_imports` (`PREVIEW` state, nothing saved yet); `302 /assets/import/:importId`. |
| `GET` | `/assets/import/:importId` | `projects: manage` | HTML | Path: `importId` | `200 HTML` validated preview showing create/update/skip/error counts per row. |
| `POST` | `/assets/import/:importId/confirm` | `projects: manage` | Redirect | Path: `importId` | Re-validates and commits preview rows in a single PostgreSQL transaction, logs `AuditAction.IMPORT` (`ASSET`), `302 /assets`. |
| `POST` | `/assets/link-client/:clientId` | `clients: manage` | Redirect | Path: `clientId`; Body: `assetIds` (string or string[]) | Manually links selected pending client-issued assets to `:clientId`, logs `AuditAction.UPDATE` (`CLIENT`), `302 /clients/:clientId/edit`. |

---

## 13. Operations Calendar and External Sync API (`/calendar`)

Except for the public revocable iCal feed (`GET /calendar/feed/:token` mounted directly in `src/app.ts`), all `/calendar` routes apply `requireAuth`, `resolveTenant` (blocked in `PAY_PER_DOC`), and `requireModuleAccess('calendar', ...)`.

| Method | Path | Access | Type | Parameters / Request Body | Success & Error Responses |
|---|---|---|---|---|---|
| `GET` | `/calendar/feed/:token` | Public (32..128 hex token; strips optional `.ics` suffix) | `.ics` Feed | Path: `token` | `200 text/calendar; charset=utf-8` (`Cache-Control: private, max-age=300`, `nosniff`, `-2m` to `+12m` events respecting feed toggles & user RBAC); `404 text/plain` if invalid/revoked. |
| `GET` | `/calendar` | `calendar: view` | HTML | None | `200 HTML` unified Month/Week/Year/Agenda calendar (`-1m` to `+3m`). |
| `GET` | `/calendar/api/events` | `calendar: view` | **JSON** | Query: `start?` (ISO date), `end?` (ISO date, max 400-day span) | `200 { "success": true, "metrics": { overdueCount, todayCount, next7DaysCount, thisMonthCount } \| null, "events": [{ id, uid, title, shortTitle, date, endDate, dateIso, endDateIso, allDay, type, categoryLabel, badgeClass, detail, description, location, clientName, projectCode, status, link, googleAddUrl, outlookAddUrl, icsDownloadUrl, isOverdue, canDelete }] }`; `500`. |
| `POST` | `/calendar/events` | `calendar: manage` | **JSON** | Body: `title` (1..255, req), `startDate` (`YYYY-MM-DD`, req), `startTime?` (`HH:MM`), `endTime?` (`HH:MM`), `allDay?` (bool), `eventType?` (`MEETING`\|`DEADLINE`\|`SITE_VISIT`\|`BILLING`\|`REMINDER`, default `MEETING`), `clientId?`, `projectId?`, `description?` (<= 2000), `location?` (<= 255) | `201 { "success": true, "event": { ... }, "message": "Event added to calendar." }`; `400`, `401`, `500`. |
| `POST` | `/calendar/events/:id/delete` | `calendar: manage` | **JSON** | Path: `id` (custom event ID) | `200 { "success": true, "message": "Event removed from calendar." }`; `401`, `404`, `500`. |
| `GET` | `/calendar/export.ics` | `calendar: view` | `.ics` File | None | `200 text/calendar; charset=utf-8` (`attachment; filename="operations-calendar.ics"`, `-3m` to `+12m`). |
| `GET` | `/calendar/events/:type/:id/export.ics` | `calendar: view` | `.ics` File | Path: `type` (`PROJECT`\|`TASK`\|`INVOICE`\|`MAINTENANCE`\|`CUSTOM`), `id` | `200 text/calendar; charset=utf-8` (`attachment; filename="<slug>.ics"`); `404 text/plain`. |
| `POST` | `/calendar/integrations/ical/rotate` | `calendar: view` | **JSON** | None | Revokes previous link and returns `200 { "success": true, "icalHttpsUrl": "...", "icalWebcalUrl": "webcal://...", "message": "..." }`; `401`, `500`. |
| `POST` | `/calendar/integrations/ical/preferences` | `calendar: view` | **JSON** | Body (optional bools): `isActive`, `includeProjects`, `includeTasks`, `includeInvoices`, `includeMaintenance`, `includeCustom` | `200 { "success": true, "feed": { id, token, isActive, includeProjects, includeTasks, includeInvoices, includeMaintenance, includeCustom, lastAccessedAt, ... }, "message": "..." }`; `401`, `500`. |
| `GET` | `/calendar/integrations/google/connect` | `calendar: view` | Redirect | None | Generates PKCE state (10-min TTL) and redirects `302` to Google OAuth 2.0 consent (or `/calendar` if unconfigured). |
| `GET` | `/calendar/integrations/google/callback` | `calendar: view` | Redirect | Query: `state`, `code`, `error?` | Exchanges tokens, saves AES-256-GCM encrypted OAuth credentials, `302 /calendar`. |
| `POST` | `/calendar/integrations/google/sync` | `calendar: view` | **JSON** | None (pushes up to 60 events from `-1m` to `+6m` with deduplication map) | `200` / `400 { "success": bool, "created": int, "updated": int, "failed": int, "message": "..." }`; `401`, `500`. |
| `POST` | `/calendar/integrations/google/disconnect` | `calendar: view` | **JSON** | None | `200 { "success": true, "message": "Google Calendar disconnected." }`; `401`, `500`. |

---

## 14. In-App and Web Push Notifications API (`/notifications`)

All `/notifications` endpoints require `requireAuth` only (personal to the signed-in user across any workspace or `SUPER_ADMIN` role).

| Method | Path | Extra Middleware | Type | Query / Request Body | Response Contract |
|---|---|---|---|---|---|
| `GET` | `/notifications` | None | HTML | Query: `tab?` (`'settings'` vs `'inbox'`) | `200 HTML` notifications inbox, push preferences, and email subscription settings UI. |
| `GET` | `/notifications/feed` | None | **JSON** (`no-store`) | Query: `limit?` (1..50, default `15`), `offset?` (>= 0), `unread?` (`'1'` unread only) | `200 { "success": true, "unreadCount": int, "total": int, "hasMore": bool, "items": [{ id, type, title, body, url, read, createdAt }] }`. |
| `GET` | `/notifications/unread-count` | None | **JSON** (`no-store`) | None | `200 { "success": true, "unreadCount": int }`. |
| `POST` | `/notifications/read-all` | None | **JSON** | None | `200 { "success": true, "updated": int }`. |
| `POST` | `/notifications/clear-read` | None | **JSON** | None | `200 { "success": true, "removed": int }`. |
| `POST` | `/notifications/:id/read` | None | **JSON** | Path: `id` | `200 { "success": true }` or `404 { "success": false }`. |
| `POST` | `/notifications/:id/delete` | None | **JSON** | Path: `id` | `200 { "success": true }` or `404 { "success": false }`. |
| `GET` | `/notifications/preferences` | None | **JSON** | None | `200 { "success": true, "preferences": { notificationsEnabled, pushEnabled, quietHoursEnabled, quietHoursStart, quietHoursEnd, timezone, mutedUntil, types: [{ type, label, description, icon, audience, configurable, inApp, push }] } }`. |
| `POST` | `/notifications/preferences` | None | **JSON** | Body (all optional): `notificationsEnabled`, `pushEnabled`, `quietHoursEnabled`, `quietHoursStart` (`HH:MM`), `quietHoursEnd` (`HH:MM`), `timezone` (IANA <= 64), `snoozeHours` (`1..168` or `0`/`null` to clear), `typeSettings` (map of configurable `NotificationType` -> `{ inApp?, push? }`) | `200 { "success": true, "preferences": { ... } }`; `500`. |
| `POST` | `/notifications/email-preferences` | None | **JSON** | Body: `{ "all": bool }` OR `{ "stream": "PLATFORM_UPDATES" \| "ACCOUNT" \| "PROJECT_INVITES" \| "ORG", "tenantId"?: string (req when `ORG`), "subscribed": bool }` | Updates email suppression preferences for the signed-in user's address: `200 { "success": true, "emailPrefs": { all, platformUpdates, account, projectInvites, orgs: [{ tenantId, name }] } }`; `400`, `500`. |
| `GET` | `/notifications/push-config` | None | **JSON** (`no-store`) | None | `200 { "success": true, "enabled": bool, "config": { apiKey, authDomain, projectId, messagingSenderId, appId, vapidKey } \| null }`. |
| `POST` | `/notifications/devices` | None | **JSON** | Body: `token` (1..4096 chars, req), `platform?` (`web`\|`android`\|`ios`\|`desktop`, default `web`), `deviceLabel?` (<= 255) | `200 { "success": true, "deviceId": "..." }`; `400`, `500`. |
| `POST` | `/notifications/devices/remove` | None | **JSON** | Body: `token?` or `id?` (`token` evaluated first) | `200 { "success": bool }`. |
| `POST` | `/notifications/test` | `outboundMessaging` | **JSON** | None | Dispatches a test notification to the current user's registered devices: `200 { "success": true, "pushed": bool, "deviceCount": int, "pushServerReady": bool }`; `429`. |

---

## 15. Workspace Settings, Payment Gateways, eTIMS, and SMS API (`/settings`)

Router middleware: `requireAuth`, `resolveTenant` (allowed in `PAY_PER_DOC` mode).

> **SECURITY:** All credential mutation, test, C2B registration, KRA eTIMS activation, WhatsApp webhook rotation, and SMS gateway endpoints strictly require `req.user.role === 'TENANT_OWNER'`. `SUPER_ADMIN` receives `403` on tenant credential operations and is instructed to manage platform-level credentials under `/admin/*`.

| Method | Path | Access / Rate Limiter | Type | Request Body / Fields | Response Contract |
|---|---|---|---|---|---|
| `GET` | `/settings` | `settings: view` | HTML (`no-store`) | None | `200 HTML` workspace settings (credentials scrubbed for non-owners and `SUPER_ADMIN`). |
| `POST` | `/settings` | `settings: manage`, `uploadLogo.single('logo')` (<= 5 MB), `verifyUpload('image')` | Redirect | Multipart/form: `name` (req), `logo` (file, magic-byte verified), `removeLogo`, profile/tax fields (`phone`, `address`, `city`, `kraPin`, `vatRegistered`), prefixes/templates/colors (`invoicePrefix`, `quotePrefix`, `invoiceNotes`, `paymentTerms`, `bankDetails`, `primaryColor`, `secondaryColor`, `accentColor`, `invoiceTemplate`), `defaultCurrency` (`has_currency_setting='1'`), `paymentOptionsJson` (<= 20 sanitized blocks when `has_payment_options='1'`), 17 `displayFields` (`has_display_fields='1'`), 22 `rec_*` receipt fields + auto-receipt settings (`has_receipt_fields='1'`), and (`TENANT_OWNER` only) Daraja STK/C2B, Card, Custom SMTP, and Custom WhatsApp credentials (blanks/`•••` keep saved secrets) | Saves settings, records `AuditAction.SETTINGS_CHANGE` (plus `PAYMENT_CREDENTIALS` audit if secrets changed), `302 /settings`. |
| `POST` | `/settings/test-payment` | `settings: manage`, `TENANT_OWNER` | **JSON** | `darajaConsumerKey`, `darajaConsumerSecret`, `darajaShortcode`, `darajaEnvironment` (`sandbox`\|`live`), `cardGatewayProvider`, `cardSecretKey`, `cardEnabled` | `200 { "success": true, "mpesa": { tested, success, message }, "card": { tested, success, message } }`; `403`, `500`. |
| `POST` | `/settings/register-c2b` | `settings: manage`, `TENANT_OWNER` | **JSON** | `darajaC2bShortcode`, `darajaShortcode`, `darajaC2bConsumerKey`, `darajaConsumerKey`, `darajaC2bConsumerSecret`, `darajaConsumerSecret`, `darajaEnvironment`, `darajaC2bResponseType` (`Completed`\|`Cancelled`) | Registers tenant C2B URLs with Safaricom (`/mpesa/c2b/v2/registerurl`): `200` / `400 { "success": bool, "alreadyRegistered"?, "message", "validationUrl", "confirmationUrl" }`; `401`, `403`, `404`, `500`. |
| `POST` | `/settings/etims/activate` | `settings: manage`, `TENANT_OWNER` | **JSON** | `etimsEnvironment` (`sandbox`\|`production`), `etimsBranchId` (`^\d{2}$`, default `'00'`), `etimsDeviceSerial` (req), `etimsItemClassCode` (`^\d{8,10}$`, req). Requires valid tenant `kraPin` (`^[AP]\d{9}[A-Z]$`) | Calls KRA `/selectInitOsdcInfo`, encrypts `cmcKey`: `200 { "success": true, "status": "ACTIVE", "message": "..." }`; `422 { "success": false, "status"?: "FAILED", "message": "..." }`; `403`, `500`. |
| `POST` | `/settings/etims/disconnect` | `settings: manage`, `TENANT_OWNER` | **JSON** | None | Disconnects eTIMS (`NOT_CONFIGURED`): `200 { "success": true, "status": "NOT_CONFIGURED", "message": "..." }`; `403`, `500`. |
| `POST` | `/settings/test-email` | `settings: manage`, `TENANT_OWNER`, `outboundMessaging` | **JSON** | Optional overrides: `customSmtpHost`, `customSmtpPort`, `customSmtpSecure`, `customSmtpUser`, `customSmtpPass`, `customSmtpFromName`, `customSmtpFromEmail`, `customSmtpReplyTo`, `testEmail` | `200` / `400 { "success": bool, "message": "..." }`; `401`, `403`, `429`, `500`. |
| `POST` | `/settings/test-whatsapp` | `settings: manage`, `TENANT_OWNER`, `outboundMessaging` | **JSON** | `whatsappProviderMode` (`PLATFORM`\|`TENANT_CUSTOM`), `testPhone?`, and custom fields (`whatsappPhoneNumberId`, `whatsappAccessToken`, `whatsappApiVersion`, `whatsappTemplateName`, `whatsappTemplateLang`) | `200` / `400 { "success": bool, "message": "...", "displayPhone"?, "verifiedName"? }`; `401`, `403`, `429`, `500`. |
| `POST` | `/settings/whatsapp-webhook/rotate` | `settings: manage`, `TENANT_OWNER` | **JSON** (`no-store`) | None | Rotates 192-bit URL token & verify token: `200 { "success": true, "callbackUrl": "...", "verifyToken": "...", "message": "..." }`; `401`, `403`, `404`, `500`. |
| `GET` | `/settings/sms` | `settings: view` | HTML (`no-store`) | None | `200 HTML` workspace SMS configuration (recipients masked; redirects `SUPER_ADMIN` without tenant to `/admin/sms`). |
| `POST` | `/settings/sms` | `settings: manage`, `TENANT_OWNER` | Redirect | `smsEnabled`, `providerMode` (`PLATFORM`\|`TENANT_CUSTOM`), `provider` (`SmsProviderKey`), `cfg_<field>` per-provider fields (see below), `platformConsent` (required for `PLATFORM`), `withdrawConsent`, `autoInvoiceReminders`, `paymentReceipts` | Saves encrypted SMS settings, `302 /settings/sms`. |
| `POST` | `/settings/sms/test` | `settings: manage`, `TENANT_OWNER`, `outboundMessaging` | **JSON** (`no-store`) | `providerMode`, `testPhone` (req for `PLATFORM`), `consent` (req for `PLATFORM`), `provider`, `cfg_<field>` | `200` / `400 { "success": bool, "message": "..." }`; `403`, `429`, `500`. |

**SMS Provider Field Matrix (`cfg_<field>` on `/settings/sms` and `p_<PROVIDER>_<field>` on `/admin/sms`):**

| Provider (`SmsProviderKey`) | Required Fields | Optional Fields |
|---|---|---|
| `AFRICASTALKING` | `username`, `apiKey` (secret) | `senderId`, `environment` (`live` \| `sandbox`) |
| `TEXIN` | `apiKey` (secret) | `senderId`, `baseUrl` |
| `TEXTSMS` | `partnerId`, `apiKey` (secret), `senderId` | `baseUrl` |
| `MOBILESASA` | `apiToken` (secret), `senderId` | `baseUrl` |
| `TWILIO` | `accountSid`, `authToken` (secret) | `fromNumber`, `messagingServiceSid` |
| `GENERIC_HTTP` | `url` (SSRF-checked public `https://`), `bodyTemplate` (JSON object) | `method` (`POST`\|`GET`), `bodyFormat` (`JSON`\|`FORM`), `authType` (`NONE`\|`BEARER`\|`BASIC`\|`HEADER`), `authHeaderName`, `username`, `apiKey` (secret), `senderId`, `phoneFormat` (`DIGITS`\|`E164_PLUS`\|`LOCAL`), `successMatch`, `messageIdPath` |

---

## 16. Tenant Subscription and Saved Card Billing API (`/subscription`)

Router middleware: `requireAuth`, `resolveTenant`, and exemption guard (whitelisted non-`SUPER_ADMIN` tenants redirect `302 /dashboard`). Routes marked `Owner` enforce `requireRole(SUPER_ADMIN, TENANT_OWNER)`.

| Method | Path | Guard / Rate Limiter | Type | Request Parameters / Body | Response Contract |
|---|---|---|---|---|---|
| `GET` | `/subscription` | Owner | HTML | None | `200 HTML` subscription dashboard, usage meters, saved cards, invoices. |
| `GET` | `/subscription/pay` & `/subscription/renew` | Authenticated tenant | HTML | Query: `planId?`, `from?` (`'create'`) | `200 HTML` checkout page (auto-generates unpaid `SUB-INV-*` invoice if none exists). |
| `POST` | `/subscription/mpesa-stk` | `paymentInitiation` | **JSON** | `invoiceId` (req), `phoneNumber` (req, `254...`) | `200 { "success": true, "checkoutRequestId", "phoneNumber", "invoiceNumber", "amount", "isSandbox", "message" }`; `400`/`401`/`404`/`429`/`500`. |
| `POST` | `/subscription/paypal/create-order` | `paymentInitiation` | **JSON** | `invoiceId` (req) | `200 { "success": true, "orderId", "currency": "USD", "amountValue", "isLive" \| "isSimulated" }` (or `isPaid: true`); `400`/`401`/`404`/`502`/`503` (`code: "PAYPAL_AUTH_ERROR"`). |
| `POST` | `/subscription/paypal/capture-order` | Authenticated tenant | **JSON** | `invoiceId` (req), `orderId` (`/^[A-Za-z0-9_-]{5,64}$/`, req) | `200 { "success": true, "message", "redirectUrl": "/dashboard" }`; `400`/`401`/`404`/`502`/`503`. |
| `POST` | `/subscription/paystack/initialize` | `paymentInitiation` | **JSON** | `invoiceId` (req), `saveCard?` (default `true`), `setAsDefault?` (default `true`) | `200 { "success": true, "authorizationUrl", "accessCode", "reference" }` (or `isPaid: true`); `400`/`401`/`404`/`502`/`500`. |
| `POST` | `/subscription/paystack/charge-saved` | `paymentInitiation` | **JSON** | `invoiceId` (req), `cardId?` (defaults to default saved card) | `200 { "success": true, "message", "reference", "redirectUrl": "/dashboard" }`; `402` (card declined, includes `errorMessage`, `gatewayResponse`); `400`/`401`/`404`/`500`. |
| `GET` | `/subscription/paystack/callback` | Authenticated tenant | Redirect | Query: `reference` or `trxref` (`/^[A-Za-z0-9_-]{6,100}$/`) | Server-side Paystack verification with tenant isolation check; `302 /dashboard`, `/subscription`, or `/subscription/pay`. |
| `POST` | `/subscription/verify-payment` | Authenticated tenant | **JSON** | `invoiceId` (req), `paymentMethod?` (`MPESA_STK`\|`MPESA_PAYBILL`\|`CARD`\|`PAYPAL`\|`BANK`\|`MANUAL`), `transactionRef` (8..20 alnum for C2B), `phoneNumber?` | `200 { "success": true, "message", "redirectUrl": "/dashboard" }`; `202 { "success": false, "pending": true, "message" }` (live STK awaiting callback); `400`/`401`/`403`/`404`/`409`/`500`. |
| `GET` | `/subscription/status/:invoiceId` | Authenticated tenant | **JSON** | Path: `invoiceId` (triggers live Daraja STK Query fallback when unpaid) | `200 { "success": true, "isPaid": bool, "status", "paymentReference", "paidAt" }`; `404`/`500`. |
| `POST` | `/subscription/cards/add` | Owner | **JSON** | `setAsDefault?` (default `true`) | Starts refundable card verification checkout: `200 { "success": true, "authorizationUrl", "accessCode", "reference", "verificationAmount", "currency" }`; `400`/`401`/`502`/`500`. |
| `POST` | `/subscription/cards/:cardId/default` | Owner | Dual JSON / Redirect | Path: `cardId` | JSON: `200 { "success": true, "message" }` or `404`. HTML: `302 /subscription#saved-cards`. |
| `POST` | `/subscription/cards/:cardId/delete` | Owner | Dual JSON / Redirect | Path: `cardId` | JSON: `200 { "success": true, "message" }` or `404`. HTML: `302 /subscription#saved-cards`. |
| `POST` | `/subscription/auto-renew` | Owner | Redirect | `autoRenew` (`'true'\|'1'\|'on'\|true` enables; else disables) | `302 /subscription#saved-cards`. |
| `POST` | `/subscription/change-plan` | Owner | Redirect | `planId` (req, must be active) | `302 /subscription/pay?planId=<planId>` or `302 /subscription`. |
| `POST` | `/subscription/switch-pay-per-doc` | Owner | Redirect | None | Switches workspace to Pay-Per-Document mode (if enabled); `302 /invoices/new`. |
| `POST` | `/subscription/cancel` | Owner | Redirect | None | Cancels active subscription; `302 /subscription`. |

---

## 17. Platform Super Admin Console and Operations API (`/admin`)

All 49 endpoints under `/admin` enforce `requireAuth` and `requireSuperAdmin` (non-`SUPER_ADMIN` users receive `403` HTML `pages/errors/403`).

### 17.1 Tenant Management and Subscription Enforcement

| Method | Path | Type | Parameters / Body | Behavior |
|---|---|---|---|---|
| `GET` | `/admin/tenants` | HTML | Standard pagination (`page`, `limit`, `q`/`search`, `startDate`, `endDate`) | Lists all organizations, subscriptions, and statuses. |
| `GET` | `/admin/tenants/new` | HTML | None | New tenant provisioning form. |
| `POST` | `/admin/tenants/new` | Redirect | `companyName` (req), `email` (req), `ownerEmail` (req, unique), `ownerPassword` (req), `phone?`, `address?`, `city?`, `kraPin?`, `planId?`, `ownerFirstName?`, `ownerLastName?` | Atomically provisions tenant, `TENANT_OWNER`, and subscription; `302 /admin/tenants`. |
| `POST` | `/admin/tenants/:id/suspend` | Redirect | Path: `id` | Suspends tenant (`is_active = false`); `302 /admin/tenants`. |
| `POST` | `/admin/tenants/:id/activate` | Redirect | Path: `id` | Re-activates tenant (`is_active = true`); `302 /admin/tenants`. |
| `POST` | `/admin/tenants/:id/toggle-whitelist` | Redirect | Path: `id` | Toggles `subscription_exempt` complimentary fee waiver; `302 /admin/tenants`. |
| `POST` | `/admin/tenants/:id/subscription` | Redirect | `planId` (req), `extendMonths?` (default `1`) | Overrides plan and extends expiry; `302 /admin/tenants`. |
| `POST` | `/admin/tenants/scan-subscriptions` | Redirect | None | Runs immediate expiry reminder and auto-renewal/enforcement scan; `302 /admin/tenants`. |

### 17.2 Background Job Queue API

| Method | Path | Type | Request Body | Response Contract |
|---|---|---|---|---|
| `GET` | `/admin/queue` | **JSON** | None | `200 { "success": true, "stats": [{ queue, status, count, oldest }], "failed": [{ id, queue, name, attempts, max_attempts, last_error, created_at, finished_at }] }`; `500`. |
| `POST` | `/admin/queue/retry` | **JSON** | `{ "jobId"?: "<digits 1..19>" }` (omitted retries all failed jobs) | `200 { "success": true, "retried": int }`; `400` (invalid `jobId`), `500`. |

### 17.3 Subscription Plans and Platform Payment Gateways

| Method | Path | Type | Parameters / Body | Response / Behavior |
|---|---|---|---|---|
| `GET` | `/admin/plans` | HTML | None | Lists subscription plans, active subscriber counts, and exchange rate. |
| `POST` | `/admin/plans` | Redirect | `name` (req), `price` (KES, req), `tier?` (`STARTER`\|`PROFESSIONAL`\|`ENTERPRISE`), `priceUsd?`, `frequency?` (`MONTHLY`\|`QUARTERLY`\|`BIANNUAL`\|`ANNUAL`\|`CUSTOM`), `intervalMonths?`, `annualPrice?`, `maxUsers?`, `maxProjects?`, `maxStorageMb?`, `freePlatformEmailsPerMonth?`, `freePlatformWhatsappPerMonth?`, `description?` | Creates plan and logs audit entry; `302 /admin/plans`. |
| `POST` | `/admin/plans/:id` | Redirect | Same fields as `POST /admin/plans` | Updates plan (`priceUsd` blank clears override to `null`); `302 /admin/plans`. |
| `POST` | `/admin/plans/:id/toggle` | Redirect | Path: `id` | Toggles plan `is_active`; `302 /admin/plans`. |
| `GET` | `/admin/payment-settings` | HTML | None | Platform payment gateway configuration (auto-generates C2B webhook token if absent). |
| `POST` | `/admin/payment-settings` | Redirect | M-Pesa STK & C2B fields, Paystack/Card (`cardEnabled`, `cardProvider`, `cardPublicKey`, `cardSecretKey`, `paystackCurrency`), Bank details, PayPal (`paypalEnabled`, `paypalEnvironment`, `paypalBusinessEmail`, `paypalClientId`, `paypalClientSecret`, `paypalCurrency`, `paypalExchangeRate`), Pay-Per-Doc (`payPerDocEnabled`, `payPerInvoicePrice`, `payPerQuotationPrice`, `payPerInvoicePriceUsd`, `payPerQuotationPriceUsd`), Google OAuth (`googleOauthEnabled`, `googleClientId`, `googleClientSecret`) | Encrypts secrets, tests PayPal OAuth if enabled, `302 /admin/payment-settings`. |
| `POST` | `/admin/payment-settings/register-c2b` | **JSON** | Platform M-Pesa STK/C2B shortcode, environment, keys, `mpesaC2bResponseType` | Registers platform C2B URLs with Safaricom -> `200` / `400 { "success": bool, "alreadyRegistered"?, "message", "validationUrl", "confirmationUrl" }`; `500`. |

### 17.4 Platform Messaging (Email, WhatsApp, SMS) and Broadcasts

| Method | Path | Extra Middleware | Type | Parameters / Body | Response / Behavior |
|---|---|---|---|---|---|
| `GET` | `/admin/notifications` | None | HTML (`no-store`) | None | Platform SMTP and Meta WhatsApp configuration. |
| `POST` | `/admin/notifications` | None | Redirect | Platform SMTP fields, Platform WhatsApp fields, `payPerDocFreeEmails`, `payPerDocFreeWhatsapp`, `returnTo?` (`'/settings'`) | Saves encrypted credentials; `302 /admin/notifications` (or `/settings`). |
| `POST` | `/admin/notifications/test-email` | `outboundMessaging` | **JSON** | Optional SMTP overrides + `testEmail` | `200` / `400 { "success": bool, "message": "..." }`; `429`, `500`. |
| `POST` | `/admin/notifications/test-whatsapp` | `outboundMessaging` | **JSON** | Optional Meta overrides + `testPhone` | `200` / `400 { "success": bool, "message": "...", "displayPhone"?, "verifiedName"? }`; `429`, `500`. |
| `POST` | `/admin/notifications/whatsapp-webhook/rotate` | None | **JSON** (`no-store`) | None | Rotates platform WhatsApp webhook token & verify token: `200 { "success": true, "callbackUrl", "verifyToken", "message" }`. |
| `GET` | `/admin/sms` | None | HTML (`no-store`) | None | Platform SMS providers, pricing, and usage dashboard. |
| `POST` | `/admin/sms` | None | Redirect | `platformSmsEnabled`, `defaultProvider`, `pricePerSms` (>= 1; bumps `pricing_version` on change), `maxUnbilledAmount`, `maxSegmentsPerMessage`, per-provider `p_<KEY>_enabled` and `p_<KEY>_<field>` | Saves encrypted provider configs; `302 /admin/sms`. |
| `POST` | `/admin/sms/test` | `outboundMessaging` | **JSON** (`no-store`) | `provider` (`SmsProviderKey`, req), `testPhone?`, `p_<PROVIDER>_<field>` | `200` / `400 { "success": bool, "message": "..." }`; `429`, `500`. |
| `GET` | `/admin/broadcasts` | None | HTML (`no-store`) | Pagination (`limit=15`) + `status?` (`BroadcastStatus`) | Broadcast campaign list. |
| `GET` | `/admin/broadcasts/new` | None | HTML | Query: `from?` (broadcast ID to clone) | Campaign composer. |
| `POST` | `/admin/broadcasts/new` & `POST` `/admin/broadcasts/:id/edit` | None | Redirect | `subject` (<= 250, req), `name?`, `preheader?`, `category?` (`ANNOUNCEMENT`\|`PROMOTION`\|`CHANGELOG`\|`NOTICE`\|`MAINTENANCE`), `htmlBody?` (<= 400k, sanitized; supports `{{first_name}}`, `{{email}}`, `{{organization}}`, `{{time:<ISO-8601 UTC>}}`), `audience?` (`TENANT_OWNERS`\|`ALL_USERS`\|`CUSTOM_ROLES`), `roles?`, `billingMode?` (`ANY`\|`SUBSCRIPTION`\|`PAY_PER_DOC`), `planIds?` (<= 50), `includeInactiveTenants?`, `includeClientPortal?`, `ignoreUnsubscribes?`, `fromName?`, `replyTo?`, `intent?` (`save`\|`send`\|`schedule`), `scheduledAt?` (`YYYY-MM-DDTHH:MM`), `tzOffset?` | Saves draft, sends immediately, or schedules; `302 /admin/broadcasts/:id[/edit]`. |
| `POST` | `/admin/broadcasts/audience-count` | None | **JSON** | Same audience/filter/category fields | `200 { "success": true, "total": int, "unsubscribed": int }`; `500`. |
| `POST` | `/admin/broadcasts/render-preview` | None | **JSON** (`no-store`) | Same broadcast input fields | `200 { "success": true, "html": "<!DOCTYPE html>..." }`; `400`. |
| `POST` | `/admin/broadcasts/test` | `outboundMessaging` | **JSON** | Broadcast input fields + `testEmail?` (default current admin email) | `200` / `400 { "success": bool, "message": "..." }`; `429`. |
| `GET` | `/admin/broadcasts/:id` | None | Dual HTML / **JSON** (`no-store`) | Query: `format=json` returns live stats JSON | JSON: `200 { "broadcast": { status, sentCount, failedCount, totalRecipients }, "stats": { ... } }`. HTML: campaign report page. |
| `GET` | `/admin/broadcasts/:id/edit` | None | HTML | Path: `id` (must be `DRAFT` or `SCHEDULED`) | Campaign editor. |
| `GET` | `/admin/broadcasts/:id/preview` | None | HTML (`no-store`) | Path: `id` | Raw rendered email preview with sample personalization data (`404` if missing). |
| `GET` | `/admin/broadcasts/:id/export` | None | CSV Download | Path: `id` | `200 text/csv; charset=utf-8` (`attachment; filename="<name>-recipients.csv"`): Email, First name, Organization, Status, Sent at, First opened, Opens, First click, Clicks, Unsubscribed at, Error. |
| `POST` | `/admin/broadcasts/:id/:action` | None | Dual JSON / Redirect | Path: `action` in `send`, `pause`, `resume`, `cancel`, `unschedule`, `duplicate`, `delete` | Executes lifecycle action & logs audit entry. JSON (XHR/Accept JSON): `200` / `400 { "success": bool, "message": "..." }`. HTML: `302`. |

### 17.5 Platform Maintenance Windows and Live Platform Health (`/admin/maintenance`)

| Method | Path | Extra Middleware | Type | Parameters / Body | Response / Behavior |
|---|---|---|---|---|---|
| `GET` | `/admin/maintenance` | None | HTML (`no-store`) | Pagination (`limit=15`) | Lists scheduled, active, completed, and cancelled maintenance windows with live state, linked email broadcast reports, and embedded Platform Health overview. |
| `GET` | `/admin/maintenance/health` | None | **JSON** (`no-store`) | Query: `refresh?` (`'1'` re-runs live provider checks; throttled server-side to at most once every 15s; full report cached 20s, live providers 5m, storage 10m) | Returns `200 { "success": true, "report": { generatedAt, overall: "ok"\|"warn"\|"down"\|"off", counts, app, server, database, queue, storage, integrations: [{ key, name, status, summary, detail?, checkedAt?, live? }] } }` covering PM2 processes, CPU/RAM/disk/inodes, PostgreSQL pool/latency, job queue & scheduler freshness, R2/local storage, and 9 third-party integrations (never exposes credentials); `500`. |
| `GET` | `/admin/maintenance/new` | None | HTML | None | Schedule maintenance window form. |
| `POST` | `/admin/maintenance/new` & `POST` `/admin/maintenance/:id/edit` | None | Redirect | `title` (<= 200, req), `descriptionHtml?` (sanitized WYSIWYG), `startsAtUtc` (ISO UTC) or `startsAt` (`YYYY-MM-DDTHH:MM`) + `tzOffset` (-840..840), `endsAtUtc` / `endsAt` (max 14-day window), `lockWrites?` (`'1'\|true`), `noticeHours?` (0..336, default `24`), `emailEnabled?`, `emailSubject?` (<= 250), `audience?` (`ALL_USERS`\|`TENANT_OWNERS`\|`CUSTOM_ROLES`), `roles?`, `billingMode?`, `planIds?`, `includeInactiveTenants?`, `includeClientPortal?`, `ignoreUnsubscribes?`, `resendEmail?` (`'1'`, edit only) | Creates or updates window, queues `MAINTENANCE` email notice if enabled, warns on overlapping windows, logs `AuditAction.CREATE`/`UPDATE` (`PLATFORM_MAINTENANCE`), `302 /admin/maintenance`. |
| `GET` | `/admin/maintenance/:id/edit` | None | HTML | Path: `id` (must be `UPCOMING` or `ACTIVE`) | Edit maintenance window form (`302 /admin/maintenance` if finished/cancelled/missing). |
| `POST` | `/admin/maintenance/render-preview` | None | **JSON** (`no-store`) | Unsaved maintenance form body | Renders exact email notice preview: `200 { "success": true, "subject": "...", "html": "<!DOCTYPE html>..." }`; `400`. |
| `POST` | `/admin/maintenance/audience-count` | None | **JSON** | Unsaved maintenance audience/filter fields | Live recipient count: `200 { "success": true, "total": int, "unsubscribed": int }`; `500`. |
| `POST` | `/admin/maintenance/test` | `outboundMessaging` | **JSON** | Maintenance form fields + `testEmail?` (default current admin email) | Sends test maintenance email (`stream: 'TEST'`): `200` / `400 { "success": bool, "message": "..." }`; `429`. |
| `POST` | `/admin/maintenance/:id/:action` | None | Dual JSON / Redirect | Path: `action` in `cancel`, `start`, `end`, `extend` (Body: `minutes` 5..1440), `send-email`, `delete` | Executes lifecycle action, invalidates process cache, logs `AuditAction.UPDATE`/`DELETE` (`PLATFORM_MAINTENANCE`). JSON: `200` / `400 { "success": bool, "message": "..." }`. HTML: `302 /admin/maintenance`. |

### 17.6 Platform Analytics and System Error Diagnostics

| Method | Path | Type | Query Parameters | Response / Behavior |
|---|---|---|---|---|
| `GET` | `/admin/analytics` | HTML | `preset`, `startDate`, `endDate`, `granularity`, `tenant`, `q`, `sort`, `ledger`, `status`, `stream`, `page`, `country`, `region`, `geoq` | Renders traffic, cookie consent, tenant usage, and billing analytics dashboard. |
| `GET` | `/admin/analytics/export` | **File Download** | Same filter params + `dataset` (`revenue` \| `client-payments` \| `tenant-usage` \| `geography`, default `revenue`) and `format` (`csv` \| `xlsx` \| `pdf`, default `csv`) | Records `AuditAction.EXPORT` (`ANALYTICS`) and returns binary attachment (`Cache-Control: no-store`). |
| `GET` | `/admin/error-logs` | HTML | Pagination (`limit=25`) + `level?` (`ERROR` \| `WARN`) | Displays system-wide diagnostic entries from `error_logs`. |

---

## 18. Appendix: Core Data Enumerations

| Enumeration | Accepted Values |
|---|---|
| `UserRole` | `SUPER_ADMIN`, `TENANT_OWNER`, `PROJECT_MANAGER`, `ACCOUNTANT`, `TEAM_MEMBER`, `CLIENT_PORTAL` |
| `PermissionLevel` | `none`, `view`, `manage` |
| `ProjectScope` | `ALL`, `ASSIGNED` |
| `ProjectStatus` | `PLANNING`, `IN_PROGRESS`, `ON_HOLD`, `COMPLETED`, `CANCELLED` |
| `TaskStatus` | `TODO`, `IN_PROGRESS`, `IN_REVIEW`, `COMPLETED`, `BLOCKED` |
| `TaskPriority` | `LOW`, `MEDIUM`, `HIGH`, `URGENT` |
| `InvoiceStatus` | `DRAFT`, `SENT`, `UNPAID`, `PARTIALLY_PAID`, `PAID`, `OVERDUE`, `CANCELLED`, `VOID` |
| `QuotationStatus` | `DRAFT`, `SENT`, `APPROVED`, `REJECTED`, `EXPIRED`, `CONVERTED` |
| `TaxClassification` | `VAT_16`, `EXEMPT`, `NON_VAT`, `ZERO_RATED`, `WITHHOLDING_3`, `WITHHOLDING_5`, `CUSTOM` |
| `TaxPricingMode` | `EXCLUSIVE`, `INCLUSIVE` |
| `PaymentMethod` | `MPESA_STK`, `MPESA_C2B`, `MPESA_B2C`, `BANK_TRANSFER`, `CASH`, `CHEQUE`, `CARD`, `PAYPAL`, `MANUAL`, `OTHER` |
| `PaymentStatus` | `PENDING`, `COMPLETED`, `FAILED`, `REVERSED`, `REFUNDED` |
| `ExpenseCategory` | `MATERIALS`, `LABOUR`, `TRANSPORT`, `EQUIPMENT`, `SUBCONTRACTOR`, `UTILITIES`, `OFFICE`, `MARKETING`, `INSURANCE`, `LICENSE_PERMITS`, `MISCELLANEOUS` |
| `ExpenseType` | `PURCHASE`, `SERVICE`, `RENTAL_HIRE`, `ASSET_USAGE`, `OTHER` |
| `BillingBasis` | `ONE_OFF`, `PER_HOUR`, `PER_DAY`, `PER_WEEK`, `PER_MONTH`, `PER_YEAR` |
| `ExpensePaymentStatus` | `PAID`, `UNPAID` |
| `ExpensePlanStatus` | `ACTIVE`, `ENDED`, `CANCELLED` |
| `AssetOwnership` | `TENANT`, `CLIENT` |
| `AssetStatus` | `AVAILABLE`, `ASSIGNED`, `UNDER_MAINTENANCE`, `RETURNED_TO_CLIENT`, `RETIRED`, `LOST_DAMAGED` |
| `AssetCondition` | `NEW`, `GOOD`, `FAIR`, `POOR`, `DAMAGED` |
| `UploadProfile` | `image`, `document`, `spreadsheet` |
| `MaintenanceFrequency` | `WEEKLY`, `BIWEEKLY`, `MONTHLY`, `QUARTERLY`, `BIANNUAL`, `ANNUAL`, `CUSTOM` |
| `MaintenanceStatus` | `ACTIVE`, `PAUSED`, `COMPLETED`, `CANCELLED` |
| `SubscriptionTier` | `STARTER`, `PROFESSIONAL`, `ENTERPRISE` |
| `SubscriptionStatus` | `TRIAL`, `ACTIVE`, `EXPIRED`, `CANCELLED`, `PAST_DUE` |
| `SmsProviderKey` | `AFRICASTALKING`, `TEXIN`, `TEXTSMS`, `MOBILESASA`, `TWILIO`, `GENERIC_HTTP` |
| `BroadcastCategory` | `ANNOUNCEMENT`, `PROMOTION`, `CHANGELOG`, `NOTICE`, `MAINTENANCE` |
| `BroadcastStatus` | `DRAFT`, `SCHEDULED`, `SENDING`, `PAUSED`, `SENT`, `CANCELLED` |
| `NotificationType` | `PAYMENT_RECEIVED`, `RECURRING_INVOICE_SENT`, `TASK_ASSIGNED`, `TASK_DUE_REMINDER`, `PROJECT_DEADLINE_REMINDER`, `PROJECT_INVITE`, `PROJECT_PROGRESS`, `CLIENT_INVOICE`, `CLIENT_FEEDBACK`, `SYSTEM` |
| `NotificationLogStatus` | `SENT`, `DELIVERED`, `READ`, `FAILED`, `SUPPRESSED` |
| `EmailStream` | `PLATFORM_UPDATES`, `ACCOUNT`, `PROJECT_INVITES`, `ORG` |
| `EmailSuppressionScope` | `ALL`, `ACCOUNT`, `PROJECT_INVITES`, `ORG` |
| `PlatformMaintenanceState` | `UPCOMING`, `ACTIVE`, `COMPLETED`, `CANCELLED` |
| `HealthStatus` | `ok`, `warn`, `down`, `off` |
| `AuditAction` | `CREATE`, `UPDATE`, `DELETE`, `LOGIN`, `LOGOUT`, `PAYMENT`, `EXPORT`, `IMPORT`, `SETTINGS_CHANGE` |
| `DocumentTemplate` | `modern`, `corporate`, `classic`, `creative`, `executive`, `compact`, `minimal`, `bold` |
