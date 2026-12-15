# PM & ERP SaaS -- Comprehensive System Manual

## 1. Executive Overview and System Architecture

PM & ERP SaaS (`pm-erp-saas` v1.0.0), developed by Free Style Code Technologies, is a multi-tenant Project Management, Invoicing, Recurring Billing, Expense Accounting, and Enterprise Resource Planning (ERP) platform. It serves agencies, engineering firms, consultancies, service businesses, and independent professionals with a single unified workspace for delivering client projects, issuing tax-compliant invoices and quotations, collecting payments, and tracking profitability.

### 1.1 Core Business Capabilities

- **Multi-Tenant Organizations and Shared Workspaces**: Complete row-level isolation per organization alongside cross-tenant project collaboration (`/workspace`) for external contractors and invited clients.
- **Project Execution, Interactive Gantt Charts, and Project Assets**: Project budgets, task milestones, predecessor dependencies with cycle detection, drag-and-resize Gantt timeline scheduling, 8-format Gantt exports (including Microsoft Project XML), magic-byte-verified file management, tenant-owned and client-issued Project Assets register (`/assets`) with custody history, auto-client linking, and safe bulk CSV/XLSX import/export, and client change proposals.
- **Quote-to-Cash Billing, Expense Costing, and Branded Documents**: Standalone and project-linked Quotations and Invoices supporting 160+ ISO 4217 world currencies, 8 branded PDF templates, 17 toggleable document display fields, 22 receipt fields, one-click bidirectional quotation-to-invoice conversion, and direct import of billable project expenses and ongoing cost plans with client markup into new quotations (`/expenses/quotable`).
- **Tax Engine and KRA eTIMS OSCU Compliance**: Full support for 16% VAT (`VAT_16`), VAT Exempt (`EXEMPT`), and Non-VAT (`NON_VAT`) classifications in both Tax-Exclusive and Tax-Inclusive pricing modes, plus live Kenya Revenue Authority (KRA) eTIMS OSCU e-invoicing with authentic QR verification codes.
- **Automated Payment Collection**: Unauthenticated Client Payment Portal (`/pay/:token`), Safaricom M-Pesa Daraja STK Push and C2B Paybill/Till auto-reconciliation, Stripe/Paystack/Flutterwave card gateways, PayPal Orders v2, saved card auto-renewals, manual payment tracking with proof uploads, and up to 20 custom rich-text payment instruction blocks.
- **Recurring Maintenance Retainers and Operations Calendar**: Automated scheduled retainer invoicing across seven frequencies with retroactive catch-up, unified Operations Calendar, private revocable iCal feeds, and direct Google Calendar OAuth 2.0 sync.
- **Multi-Channel Messaging and Notifications**: Dual-mode Email (Platform quota or Custom SMTP), Meta WhatsApp Business Cloud API with webhook delivery tracking, 6-provider SMS gateway plus billed Platform SMS, in-app notification center, Firebase Cloud Messaging (FCM) Web/PWA Push notifications, and Super Admin Email Broadcast campaigns.
- **Accounting, Audit Trail, and Platform Analytics**: Cash vs invoiced revenue metrics, receivables aging, VAT Position Estimator (Output vs Input VAT), immutable workspace audit logs, and privacy-preserving platform traffic and revenue analytics.

### 1.2 Technology Stack and Architectural Guarantees

| Layer | Technology / Implementation | Key Operational Design |
|---|---|---|
| Runtime and Language | Node.js (CommonJS) + TypeScript 5.9 (`strict: true`) | Compiled to `dist/` via `tsc`; views copied to `dist/views`. |
| Web Framework and Views | Express 5 (`express@^5.2.1`) + EJS (`express-ejs-layouts`) | Zero inline `<style>`, `style=`, inline `<script>`, `on*=`, or `javascript:` handlers across all views (enforced by automated Jest architecture tests). |
| Frontend Bundling | Webpack 5 + `css-minimizer` + `webpack-obfuscator` | Production serves obfuscated JS/CSS/SW bundles from `public/obfuscated/` without source maps, never exposing readable source scripts. |
| Primary Database | PostgreSQL via native `pg` (`node-postgres`) Pool | Parameterized raw SQL strictly isolated inside `src/models/` (verified by Jest). Automatic retry on pre-execution timeouts and read-only transient disconnects. |
| Sessions, Queue, and Rate Limits | PostgreSQL (`user_sessions`, `background_jobs`, `scheduled_job_runs`, `rate_limit_buckets`) | Zero Redis dependency. Uses `FOR UPDATE SKIP LOCKED` and `LISTEN/NOTIFY` for instant worker wake-up and crash-safe retries. |
| PDF and Export Pipeline | Dual-engine: Headless Chrome (`puppeteer-core`) + native `pdfkit` fallback; SheetJS `xlsx` (`0.20.3`) for spreadsheets | Puppeteer renders offline with JavaScript disabled and external network requests aborted; falls back transparently to `pdfkit` if headless Chrome is unavailable. Spreadsheet imports enforce magic-byte checks, 60 MB zip-bomb limits, and formula-free parsing. |
| Object Storage | Cloudflare R2 (`@aws-sdk/client-s3`) with local disk fallback | Tenant-isolated prefixes (`tenants/{tenantId}/{projects,branding,payment-proofs,documents}`) and path-traversal guards. |
| Process Management and Edge | PM2 (`pm-erp-saas` cluster + `pm-erp-worker` fork), Nginx, PgBouncer, Cloudflare | Separates HTTP traffic from heavy PDF rendering and slow external APIs; PgBouncer pools transactions while worker `LISTEN` uses `DATABASE_DIRECT_URL`. |

<!-- DIAGRAM:diagram_system_topology|Figure 1: Production Deployment, Process Topology, and Data Architecture -->

---

## 2. Getting Started, Account Setup, and Billing Models

### 2.1 Registration and Onboarding Paths

New organizations can sign up at `/auth/register` (Email and Password) or via **Continue with Google** (`/auth/google`, using OAuth 2.0 with PKCE S256). At registration, the user selects one of two billing modes:

1. **Subscription Mode (30-Day Free Trial)**: Unlocks the full ERP suite (Projects, Gantt Charts, Calendar, Maintenance Retainers, Quotations, Invoices, Expenses, Accounting, Team, Clients, Settings, and Audit Logs). New workspaces automatically start in `TRIAL` status for 30 calendar days with `auto_renew = true`.
2. **Pay-Per-Document Mode (`PAY_PER_DOC`)**: Tailored for freelancers and occasional issuers who only need Quotations, Invoices, Clients, Settings, and Billing without a monthly subscription commitment. Documents are drafted free and unlocked individually via M-Pesa STK Push or Platform C2B (default KES 10 per invoice or quotation, configurable by Super Admin).

> **NOTE:** Workspaces on Pay-Per-Document mode can upgrade to a full Subscription Plan at any time from `/subscription`, and subscribed workspace owners can switch to Pay-Per-Document mode when platform `payPerDocEnabled` is active.

### 2.2 Subscription Plans, Quotas, and Global Currency Pricing

Super Administrators can modify all plans dynamically at `/admin/plans`. Baseline platform tiers provisioned during deployment initialization (`npm run db:deploy:init`) are:

| Plan Tier | Monthly (KES) | Annual (KES) | Default USD | Max Users | Max Projects | Max Storage | Free Platform Emails / Mo | Free Platform WhatsApp / Mo |
|---|---|---|---|---|---|---|---|---|
| Starter (`STARTER`) | KES 1,500 | KES 15,000 | USD 5.00 | 5 | 10 | 500 MB | 50 | 20 |
| Professional (`PROFESSIONAL`) | KES 4,500 | KES 45,000 | USD 10.00 | 25 | 50 | 2,000 MB | 250 | 100 |
| Enterprise (`ENTERPRISE`) | KES 12,000 | KES 120,000 | USD 15.00 | 100 | 500 | 10,000 MB | 1,000 | 500 |
| Pay-Per-Document | KES 10 / doc | N/A | Configured / Converted | Single-workspace | Disabled | Per-doc | 5 (configurable) | 0 (configurable) |

**Geo-Aware Currency Pricing**: Public marketing, registration, and billing pages detect visitor location via `CF-IPCountry` / `X-Country-Code` headers (displaying `KES` in Kenya and `USD` internationally). Visitors can switch currencies manually via `?currency=KES` or `?currency=USD` (saved for 30 days in cookie `pmerp_pricing_currency`). USD amounts use explicit `price_usd` overrides when configured, falling back to `KES / paypal_exchange_rate` (default `130`).

### 2.3 Trial Expiry, Auto-Renewal, Read-Only Grace Mode, and Whitelisting

- **3-Day Renewal Reminders**: The hourly `cron.subscriptionChecks` job emails workspace owners once per day at 3, 2, and 1 days before expiry (deduplicated per subscription per calendar day).
- **Automated Saved-Card Renewal**: When `current_period_end` passes and `auto_renew` is enabled with a saved Paystack default card, the worker generates/reuses an unpaid `SUB-INV-YYYY-XXXXXX` invoice and charges the card automatically. On failure, the gateway decline reason is saved to `last_billing_error` and emailed to the owner.
- **Read-Only Grace Mode**: If a subscription expires without renewal or is cancelled, **no data is deleted**. Existing records remain readable, existing client payment links (`/pay/:token`) continue working, and owners can still draft/unlock single Pay-Per-Document invoices/quotations (when enabled). Creating or editing other records redirects to `/subscription/pay?from=create` (or returns HTTP `402` for JSON requests).
- **Complimentary Whitelisting (`subscription_exempt`)**: Super Administrators can exempt selected organizations (e.g., partner or internal tenants) from subscription expiry, storage caps, monthly Email/WhatsApp quotas, Pay-Per-Doc locks, and Platform SMS charges.

### 2.4 Workspace Initial Setup Checklist

After creating a workspace, the `TENANT_OWNER` should complete these steps under **Settings (`/settings`)**:

1. **Company Profile and Branding**: Enter legal business name, phone, physical address, city, KRA PIN / Tax ID, upload company logo (PNG/JPG/WebP/SVG up to 5 MB), and choose Primary, Secondary, and Accent brand colors.
2. **Default Currency and Tax Posture**: Select the organization's default ISO 4217 currency and enable **VAT Registered** if charging 16% VAT by default.
3. **Document Templates and Numbering**: Configure invoice/quotation prefixes (e.g., `INV`, `QUO`), select one of the 8 PDF templates, customize the 17 document display toggles, and configure Receipt numbering and auto-dispatch preferences.
4. **Payment Methods**: Add bank/payment instructions using Rich-Text Payment Options blocks, and optionally configure M-Pesa Daraja (STK Push and C2B) and/or a Card Gateway.
5. **Messaging Channels**: Choose Platform Email/WhatsApp (included in plan quota) or connect Custom SMTP, Custom Meta WhatsApp Business API, and SMS (`/settings/sms`).
6. **Clients and Team**: Add initial clients (`/clients/new`) and invite or create team members (`/team/new`) with tailored module permissions.

---

## 3. User Roles, Granular Permissions, and Multi-Tenancy

### 3.1 Role Hierarchy and Default Module Permissions

The platform enforces six roles arranged in a strict hierarchy. Workspace owners (`TENANT_OWNER`) and platform administrators (`SUPER_ADMIN`) hold full `manage` access across all 11 workspace modules. Every other user inherits default permissions for their role, which an administrator can override individually on `/team/:id/edit` (`none`, `view`, or `manage`):

| Workspace Module | `TENANT_OWNER` | `PROJECT_MANAGER` | `ACCOUNTANT` | `TEAM_MEMBER` | `CLIENT_PORTAL` |
|---|---|---|---|---|---|
| Projects & Gantt (`projects`) | Manage | Manage | View | View | View (writes blocked) |
| Operations Calendar (`calendar`) | Manage | Manage | View | View | None |
| Maintenance Retainers (`maintenance`) | Manage | Manage | View | None | None |
| Quotations (`quotations`) | Manage | Manage | Manage | None | None |
| Invoices & Receipts (`invoices`) | Manage | View | Manage | None | View |
| Expenses (`expenses`) | Manage | Manage | Manage | None | None |
| Accounting (`accounting`) | Manage | None | Manage | None | None |
| Team Directory (`team`) | Manage | Manage | None | None | None |
| Clients Directory (`clients`) | Manage | Manage | Manage | None | None |
| Organization Settings (`settings`) | Manage | None | None | None | None |
| Audit Logs (`audit_logs`) | Manage | None | None | None | None |

**Project Scope (`ALL` vs `ASSIGNED`)**: Each team member has a `project_scope` attribute:
- `ALL` (default for Owners, Project Managers, Accountants): Can view all projects and related billing/calendar items permitted by their module roles.
- `ASSIGNED` (default for Team Members and Client Portal users): Restricts visibility across Projects, Tasks, Expenses, Maintenance, Calendar, Invoices, and Quotations strictly to projects to which the user is assigned or holds tasks.

**Owner-Exclusive Boundaries**: Only `TENANT_OWNER` users may manage payment gateway credentials (Daraja, Card), KRA eTIMS OSCU activation, Custom SMTP/WhatsApp/SMS credentials, and Subscription billing/saved cards. To uphold strict credential isolation, even `SUPER_ADMIN` cannot alter or test a tenant's private gateway credentials from `/settings`.

### 3.2 External Collaborators and Shared Projects Workspace (`/workspace`)

Organizations can collaborate with external freelancers, subcontractors, and clients without creating full internal seats:

1. **Invitation Delivery**: On a project's **Access & Invites** tab, staff send up to 20 email invitations at once (`MEMBER` or `CLIENT` access role, custom title, optional note, or link-only mode). Tokens expire after 14 days, are stored SHA-256 hashed for verification, and AES-GCM encrypted for copy-link convenience.
2. **Guest Onboarding**: Recipients open `/invite/:token`. Existing users sign in and accept; new users register directly at `/invite/:token/register`, creating a tenant-less guest account (`users.tenant_id = NULL`).
3. **Shared Workspace Capabilities**:
   - **External Collaborators (`MEMBER`)**: View shared project overview, milestones, shared documents, and project team; update task statuses on milestones assigned to them.
   - **Invited Clients (`CLIENT`)**: View project progress and milestones, download shared documents, view and pay linked invoices and download receipts, submit general notes or milestone-specific notes, and propose scope changes (`project_client_feedback`). Clients cannot edit tasks, budgets, or billing items.

---

## 4. Workspace Navigation and Core User Interface

- **Dashboard (`/dashboard`)**: Displays real-time KPI cards (Active Projects, Active Clients, Pending Tasks, Revenue Collected, Outstanding Balance), recent projects, recent invoices, active assigned tasks, and quick creation shortcuts. `SUPER_ADMIN` accounts land on a platform-wide dashboard summarizing total tenants, active subscriptions, and system activity.
- **Contextual Help Centre (`/docs`)**: Built-in documentation covering 13 public categorized guides (including **Project assets**) with full-text search (`/docs/search`), plus a **restricted 14th category (`Platform administration`, `/docs/platform-admin`, 10 operational guides)** visible exclusively to signed-in `SUPER_ADMIN` accounts (non-admins receive `404`; restricted pages emit `Cache-Control: private, no-store` and `X-Robots-Tag: noindex, nofollow` and are excluded from `/sitemap.xml` and the public search index, loading instead via `?scope=admin`). Every in-app page — including `/admin/*` consoles for Super Admins — features a sidebar **"Guide for this page"** link mapped via `DocsService.helpUrlForPath()` directly to the relevant article.
- **Revamped Public Marketing Experience (`/`, `/free-*`, `/pricing`)**: Public landing pages showcase 14 real WebP application screenshots (`public/images/screenshots/*.webp` + `og-preview.png`) captured via an automated zero-PII headless Chrome pipeline (`src/scripts/captureMarketingScreenshots.ts`), complete with interactive tabbed product tours (`.shot-switcher`) and an accessible click-to-zoom screenshot lightbox (`#shotLightbox`).
- **Appearance and PWA Support**: Top navbar provides a dark/light theme toggle, live notification bell with unread counter, and a Progressive Web App (PWA) install prompt (powered by `/manifest.json` and `/sw.js`) enabling desktop and mobile home-screen installation and Web Push notifications.
- **Platform Maintenance Banner**: When the Super Admin schedules platform maintenance, a banner appears at the top of every in-app page and on the sign-in and registration pages. It shows the maintenance title, start or end time converted to the viewer's own time zone (with the zone name), and an expandable **Details** section containing the admin's description. An optional advance notice can be dismissed; the banner shown while maintenance is running cannot. If the admin has paused editing, the banner states that creating, editing, and deleting are paused, and those buttons and links are greyed out (see Section 13.1).
- **User Profile (`/profile`)**: Every signed-in user (including external guests and Super Admins) can update their name, phone number, M-Pesa payout number, and password (minimum 8 characters, hashed with bcrypt cost 12).

---

## 5. Project Management, Gantt Charts, and Client Collaboration

### 5.1 Project Lifecycle and Workspace Tabs

Projects are created at `/projects/new` (subject to plan `maxProjects` quota) with a unique per-tenant project code (e.g., `PRJ-001`), optional client link, budget, start/end dates, scope description, and initial status (`PLANNING`, `IN_PROGRESS`, `ON_HOLD`, `COMPLETED`, `CANCELLED`). Staff may also send initial team and client invitations during creation.

Opening a project (`/projects/:id`) exposes nine structured tabs:
1. **Overview**: Key dates, budget utilization (% invoiced), completion progress, client details, and description.
2. **Tasks**: Filterable task list (All, Active, Completed, Overdue) with priorities (`LOW`, `MEDIUM`, `HIGH`, `URGENT`), statuses (`TODO`, `IN_PROGRESS`, `IN_REVIEW`, `COMPLETED`, `BLOCKED`), estimated vs actual hours, progress percentage (`0..100`), assignee, and predecessor link (`depends_on_task_id`). Setting status to `COMPLETED` automatically updates `progress_pct` to `100`. Circular dependency chains and self-dependencies are blocked at both service and database constraint levels.
3. **Gantt Chart**: Interactive timeline supporting Day, Week, Month, and Quarter zoom levels, Today/Fit viewport controls, drag-to-reschedule bars, edge-resize start/due dates (persisted asynchronously via `POST /projects/:id/tasks/:taskId/schedule`), dependency connector arrows with schedule-conflict warnings (when a dependent task starts before its predecessor finishes), inferred date styling, and 1-day milestone diamonds.
4. **Assets**: Displays all tenant-owned and client-issued equipment currently assigned to the project, with quick shortcuts to add an asset or export the project's equipment list to PDF or Excel (client equipment also appears in the client's `/workspace/projects/:id` view).
5. **Billing**: Consolidated list of invoices, quotations, and expenses tied to the project, with quick creation links.
6. **Documents**: Upload files up to 15 MB (PDF, Word, Excel, CSV, TXT, ZIP, PNG/JPG/WebP/SVG), guarded on upload by post-Multer magic-byte verification (`verifyUpload('document')`). Includes magic-byte verified inline preview (PDF, images, text up to 512 KB, Excel/CSV spreadsheets up to 10 sheets x 300 rows, DOCX paragraphs, ZIP listings), direct download, and storage quota tracking.
7. **Team**: Assign internal workspace users with project roles (e.g., Team Leader, Lead Engineer, Contributor) and hourly/fixed rates.
8. **Access & Invites**: Manage external collaborators and client invitations (copy link, resend email, revoke pending invite, remove participant, review participation activity).
9. **Client Feedback**: Review client notes and change proposals, mark items read, and formally **Accept** or **Decline** proposals with written staff responses (triggering instant notifications back to the client).

### 5.2 Multi-Format Gantt Chart Exports

From the Gantt Chart toolbar (`GET /projects/:id/gantt/export`), any user with `projects: view` can export the currently filtered view (respecting status, assignee, keyword search, zoom level, dependency arrow toggle, and timezone offset) into eight formats:

| Format (`format=`) | Content Type | Capabilities |
|---|---|---|
| `pdf` | `application/pdf` | Paper sizing (`auto`, `a4`, `a3`, `letter`, `fit` single-page), vector timeline via headless Chrome with subtle platform branding footer. |
| `png` / `jpeg` | `image/png`, `image/jpeg` | High-resolution raster chart snapshots for presentations and client reports. |
| `svg` | `image/svg+xml` | Scalable vector chart markup for editing or web embedding. |
| `xlsx` | Excel `.xlsx` | Structured spreadsheet workbook (`xlsx`) containing task schedules, assignees, dependencies, and progress. |
| `csv` / `json` | `text/csv`, `application/json` | Machine-readable flat or hierarchical task datasets. |
| `mspdi` | `application/xml` | Microsoft Project XML (MSPDI) schema compatible with MS Project, ProjectLibre, and GanttProject. |

### 5.3 Project Assets and Equipment Register (`/assets`)

The **Project Assets** module tracks operational equipment used across projects (laptops, tools, test meters, generators, vehicles) — both **company-owned (`TENANT`)** and **client-issued (`CLIENT`)**. Access inherits the workspace's `projects` module permission (`view` or `manage`) and respects `ASSIGNED` project scoping; `CLIENT_PORTAL` accounts are blocked from the full register and see only equipment issued to their shared projects inside `/workspace`.

- **Identification & Statuses**: Supports unique per-tenant **Asset tags** (auto-generated as `AST-0001`, `AST-0002`... when omitted), unique **Serial numbers**, model, manufacturer, category, up to 20 custom labels, and six lifecycle statuses: `AVAILABLE`, `ASSIGNED` (In use), `UNDER_MAINTENANCE`, `RETURNED_TO_CLIENT`, `RETIRED`, and `LOST_DAMAGED`.
- **Custody & Handover Lifecycle**: Every checkout (`POST /assets/:id/assign`), check-in (`POST /assets/:id/release`), and return to client (`POST /assets/:id/return`) records dates, project, team holder, and condition (`NEW`, `GOOD`, `FAIR`, `POOR`, `DAMAGED`) in the immutable custody log (`asset_assignments`, enforcing at most one open assignment per asset).
- **Pending Client Auto-Linking**: Client-issued equipment can be logged before the client exists in the directory using pending contact details (name, email, phone, KRA PIN). A PostgreSQL trigger (`trg_clients_link_assets` on `clients`) automatically links matching assets when a client is created or updated (matching by email, normalized last-9-digit phone, KRA PIN, or unique normalized name). Ambiguous same-name matches are listed on `/clients/:id/edit` for one-click manual confirmation (`POST /assets/link-client/:clientId`).
- **Expense Linkage**: When creating an asset, ticking **Record as a project expense** posts its purchase or hire cost directly to `/expenses` linked via `expenses.asset_id` so asset-related spend appears on both the asset detail page and Accounting reports.
- **Safe Bulk Import and Multi-Format Export**: Download a 22-column `.csv` or `.xlsx` template (`/assets/import/template`), upload up to 5 MB / 5,000 rows (`/assets/import`), inspect the validated preview (choosing whether duplicate tags/serials `skip` or `update` and whether blank tags auto-generate), and commit atomically in one transaction. Filtered registers export cleanly to `CSV`, `XLSX`, or `PDF` (`/assets/export`) using headers identical to the import template for round-trip edits.

---

## 6. Clients and Team Management

### 6.1 Client Directory (`/clients`)

Stores reusable client profiles: organization/client name, contact person, email, phone, street address, city, country (default `Kenya`), Tax ID / KRA PIN, and internal notes. Clients can be deactivated (`POST /clients/:id/toggle-status`) rather than hard-deleted so historical projects, quotations, invoices, and receipts remain intact. Opening `/clients/:id/edit` also displays **Equipment issued by this client** along with any unlinked pending client assets matching that client for one-click linking (`POST /assets/link-client/:clientId`).

### 6.2 Team Directory (`/team`)

Workspace owners and Project Managers (with `team: manage`) add internal users at `/team/new` up to the subscription plan's `maxUsers` cap. Each member profile records role preset, custom 11-module permissions, `projectScope` (`ALL` or `ASSIGNED`), hourly rate, phone, and M-Pesa payout number. Users cannot deactivate their own account; deactivating a departing user immediately terminates session access on their next request while preserving audit history.

---

## 7. Quotations, Invoicing, Receipts, and Tax / KRA eTIMS Compliance

<!-- DIAGRAM:diagram_quote_to_cash|Figure 2: Quote-to-Cash, Payment Portal, Automated Receipting, and KRA eTIMS Lifecycle -->

### 7.1 Quotations and Bidirectional Invoice Conversion

Quotations (`/quotations`) support both saved directory clients and standalone walk-in recipients (with an optional **"Also save to Clients"** toggle and inline **"+ Quick Project"** creation). When a project is selected on `/quotations/new`, `public/js/quotation-costs.js` queries `GET /expenses/quotable?projectId=...` and offers any unquoted project expenses or ongoing cost plans flagged **Include in quotation** (priced net of VAT plus the configured client markup percentage). Saving the quotation records those references in `quotation_cost_sources` so the same project cost is never offered twice. Each quotation tracks `valid_until` and progresses through `DRAFT`, `SENT`, `APPROVED`, `REJECTED`, `EXPIRED`, and `CONVERTED`.

Clicking **Convert to Invoice** (`POST /quotations/:id/convert`) copies the recipient, project, currency, tax settings, and line items into a new invoice and links the two records bidirectionally:
- Updating line items or tax settings on a converted quotation automatically updates the linked invoice.
- Deleting a converted invoice restores the source quotation so it can be revised or re-converted.

### 7.2 Invoices, Multi-Currency Support, and Branding Templates

Invoices (`/invoices`) feature collision-safe auto-numbering (`{PREFIX}-{YYYY}-{0001}`), 160+ searchable ISO 4217 world currencies formatted with PDF-safe ISO prefixes (e.g., `KES 25,000.00`, `USD 1,250.00`), and eight branded PDF templates: `modern`, `corporate`, `classic`, `creative`, `executive`, `compact`, `minimal`, and `bold`. Each invoice supports:

- Per-document template and custom hex accent color overrides (`POST /invoices/:id/customize`).
- 17 workspace-configurable display field toggles (tenant/client contact info, KRA PINs, bank/payment options, M-Pesa details, tax breakdown, discount, project, notes, terms, eTIMS QR).
- Lifecycle statuses: `DRAFT`, `SENT`, `UNPAID`, `PARTIALLY_PAID`, `PAID`, `OVERDUE`, `CANCELLED`, and `VOID`.
- Multi-channel reminder dispatch (`POST /invoices/:id/send-reminder`) queuing Email (with PDF invoice attached), WhatsApp, and/or SMS notifications, plus a copyable client payment link (`/pay/:publicToken`).

### 7.3 Tax Engine (VAT Classifications and Inclusive/Exclusive Pricing)

The tax engine (`src/utils/taxCalculator.ts`) computes totals accurately across three primary document classifications and two pricing modes:

| Classification | Tax Rate | Document Heading | Accounting VAT Treatment |
|---|---|---|---|
| `VAT_16` | 16% | Tax Invoice | Included in Output VAT taxable sales. |
| `EXEMPT` (`ZERO_RATED`) | 0% | Tax Invoice | Tracked separately as VAT-Exempt sales in Accounting. |
| `NON_VAT` | 0% | Invoice | Tracked as Non-VAT / pass-through disbursements. |

- **Tax-Exclusive (`EXCLUSIVE`)**: `Taxable = (Qty x UnitPrice) - Discount`; `Tax = Taxable x (Rate / 100)`; `Total = Taxable + Tax`.
- **Tax-Inclusive (`INCLUSIVE`)**: `Total = (Qty x UnitPrice) - Discount`; `Taxable = Total / (1 + Rate / 100)`; `Tax = Total - Taxable`.

### 7.4 KRA eTIMS OSCU e-Invoicing Integration

Organizations operating in Kenya can connect their KRA eTIMS Online Sales Control Unit (OSCU) directly under **Settings > Tax & eTIMS**:

1. **Activation (`POST /settings/etims/activate`)**: Requires a valid KRA PIN (`^[AP]\d{9}[A-Z]$`), 2-digit Branch ID (default `00`), OSCU Device Serial Number, and 8–10 digit KRA Item Classification Code. The platform calls KRA `/selectInitOsdcInfo` (Sandbox `etims-api-sbx.kra.go.ke` or Production `etims-api.kra.go.ke`), stores the returned `cmcKey` encrypted with AES-256-GCM along with `sdcId` and `mrcNo`, and sets tenant eTIMS status to `ACTIVE`.
2. **Automatic Item Registration and Sale Submission**: When a KES invoice is created, the service ensures a generic service item is registered per tax code (`VAT_16 -> B`, `EXEMPT -> A`, `ZERO_RATED -> C`, `NON_VAT -> D`), allocates a monotonic per-tenant KRA `invcNo` (reused safely across retries), and submits the sale via `/saveTrnsSalesOsdc` in East Africa Time (`Africa/Nairobi`). Non-KES invoices are automatically marked `SKIPPED`.
3. **Retry Queue and Compliance Gate**: The `cron.etimsQueue` job sweeps pending/failed submissions every 5 minutes (up to 6 attempts) with manual retry available at `POST /invoices/:id/etims/retry`. **Strict Compliance Rule**: An invoice PDF **never** renders a KRA verification block, receipt signature, or QR code unless tenant status is `ACTIVE` AND invoice `etims_status` is `SENT` with a genuine KRA `rcptSign`.

### 7.5 Manual Payments, Payment Proofs, and Automated Receipts

Staff can record offline payments (Bank Transfer, Cash, Cheque, Manual M-Pesa, Card, Other) at `POST /invoices/:id/payments/manual` with an optional payment proof attachment (up to 15 MB). Every completed payment generates a sequential receipt number (`REC-YYYY-...`). When the invoice's remaining balance reaches zero (`<= 0.01`), a consolidated **Final Settlement Receipt** (`full_receipt_number`) is also issued.

Under **Settings > Receipt Customization**, owners configure 22 receipt display toggles (matching invoice theme or standalone template, custom receipt prefix, PAID watermark, instalment history table, footer note) and automated dispatch rules (`autoSendPaymentReceipt`, `autoSendFinalReceipt`, channel `EMAIL`, `WHATSAPP`, or `BOTH`). All receipt PDFs are rendered and emailed asynchronously by the `messaging` worker queue.

### 7.6 Pay-Per-Document Unlock Flow

In `PAY_PER_DOC` mode (or when an expired tenant drafts a single document while `payPerDocEnabled` is active), the created invoice or quotation starts locked (`requires_doc_payment = true`, `doc_payment_status = 'PENDING'`). Downloading PDFs, printing, or exposing `/pay/:token` opens the Unlock Modal:
- Total unlock amount equals the server-configured document fee plus any unbilled Platform SMS charges (reserved atomically in `sms_messages`).
- Users unlock immediately via M-Pesa STK Push (`POST /invoices/:id/unlock/mpesa-stk`) or by paying to the Platform Paybill/Till and verifying the M-Pesa confirmation code (`POST /invoices/:id/unlock/confirm`).

---

## 8. Getting Paid and Payment Gateway Configuration

### 8.1 Public Client Payment Portal (`/pay/:token`)

Every unlocked invoice carries a unique unguessable `public_token`. Sharing `https://<APP_URL>/pay/<token>` allows clients to settle invoices without logging in:
- View branded invoice details, line items, and custom Payment Options blocks.
- Download the official Invoice PDF (`/pay/:token/invoice`) and per-payment or final Consolidated Receipt PDFs (`/pay/:token/receipt`).
- Trigger **M-Pesa STK Push** (with automatic live Daraja STK Query fallback during status polling).
- Pay via **M-Pesa Paybill / Buy Goods Till (C2B)** and verify their M-Pesa confirmation code directly against verified Daraja C2B ledger records (anti-spoofing protection).
- Settle via **Card Checkout** when the tenant has enabled Stripe, Paystack, or Flutterwave.

### 8.2 Tenant Payment Gateway Configuration (`/settings`)

Workspace owners (`TENANT_OWNER`) configure payment methods under **Settings > Payment Gateways**:

1. **M-Pesa Daraja STK Push**: Enter Consumer Key, Consumer Secret, Passkey, Business Shortcode, Shortcode Type (`PAYBILL` or `TILL`), and Environment (`sandbox` or `live`). Test credentials live via **Test Payment Config** (`POST /settings/test-payment`).
2. **M-Pesa C2B Auto-Reconciliation**: Enable C2B, optionally supply separate C2B shortcode/keys, select Validation Response Type (`Completed` accepts unrecognized references for manual matching; `Cancelled` rejects unknown account references with `C2B00012`), and click **Register C2B URLs** (`POST /settings/register-c2b`). Safaricom receives the tenant's unique 192-bit webhook URLs (`/api/payments/c2b/:token/validate` and `/confirm`). Incoming payments auto-reconcile by exact or normalized `BillRefNumber` (e.g., `INV20260009` matches `INV-2026-0009`), or for Buy Goods Tills by unambiguous amount + 9-digit phone tail match.
3. **Card Gateways**: Configure Stripe, Paystack, or Flutterwave public and encrypted secret keys to enable online card payment tabs on client invoices.
4. **Rich-Text Payment Options**: Create up to 20 titled, individually toggleable rich-text instruction blocks (Bank Wire, Bank Paybill, Till, Mobile Money, Crypto, or Custom Terms). All HTML is strictly sanitized on save and render (`sanitize-html`, safe tags only, external links forced to `rel="noopener noreferrer" target="_blank"`) and rendered cleanly across web views, Puppeteer PDFs, and PDFKit exports.

### 8.3 Tenant Subscription Billing and Saved Card Vault (`/subscription`)

Workspace owners manage platform billing at `/subscription` and `/subscription/pay`:
- **M-Pesa STK & Platform C2B**: Pay `SUB-INV-*` renewal invoices via STK Push or Platform Paybill/Till with automatic matching.
- **Paystack Card Checkout & Saved Cards**: Save a reusable Visa/Mastercard authorization during checkout or via **Add Card** (which performs a small refundable verification hold: KES 50 / NGN 50 / USD 1 / GHS 2 / ZAR 10, immediately auto-refunded). Only Paystack's `authorization_code` and masked metadata (brand, last 4 digits, expiry, bank) are stored in `tenant_payment_cards` — raw PAN/CVV numbers never touch the server. Owners can set a default card, remove cards, run one-click saved card settlement, and toggle **Auto-Renew**.
- **PayPal Business Orders v2**: Creates and captures USD PayPal orders (converted from KES or priced explicitly in USD).

---

## 9. Recurring Maintenance Retainers and Automated Billing (`/maintenance`)

The Maintenance module automates recurring retainer and support contracts:

- **Supported Frequencies**: `WEEKLY`, `BIWEEKLY`, `MONTHLY`, `QUARTERLY`, `BIANNUAL`, `ANNUAL`, and `CUSTOM` (arbitrary `interval_months` from 1 to 120).
- **Calendar-Accurate Scheduling**: Next due dates advance using UTC anchor-day calendar arithmetic (`src/utils/billingSchedule.ts`) to avoid month-end drift. Optional `end_date` automatically transitions completed contracts to `COMPLETED`.
- **Retroactive Accrued Catch-Up**: When creating a contract with a past `startDate`, checking **Generate Past Invoices** automatically generates invoices for all elapsed billing periods up to today.
- **Automated Daily Execution**:
  - **00:05 Daily (`cron.recurringBilling`)**: Generates invoices for active retainers due on or before today, advances `next_due_date`, and dispatches notifications across Email (PDF attached), WhatsApp, and SMS per contract toggles.
  - **08:30 Daily (`cron.dueInvoiceReminders`)**: Sweeps due and overdue automated invoices and sends scheduled reminders.
- **Manual Controls**: Staff can pause/resume contracts (`ACTIVE` <-> `PAUSED`), trigger **Invoice Now** on an individual contract, run **Run Billing Now** across the workspace, and inspect all invoices generated for a contract via `GET /maintenance/:id/invoices`.

---

## 10. Operations Calendar and External Calendar Sync (`/calendar`)

The Operations Calendar unifies five operational timelines into Month, Week, Year, and Agenda views with top summary KPIs (Overdue, Due Today, Next 7 Days, This Month):

- **Aggregated Sources**: Project deadlines, Task due dates, Invoice due dates, Maintenance renewal dates, and Custom Events (`MEETING`, `SITE_VISIT`, `DEADLINE`, `BILLING`, `REMINDER`).
- **Role-Aware Visibility**: Automatically enforces the user's module permissions and `projectScope` (`ALL` vs `ASSIGNED`), ensuring restricted staff only see events for projects and billing modules they are authorized to access.
- **One-Time `.ics` Export**: Export any single event (`/calendar/events/:type/:id/export.ics`) or the entire operations schedule (`/calendar/export.ics`, `-3` months to `+12` months) as RFC 5545 iCalendar files.
- **Live Subscribable iCal Feed**: Each user has a private revocable feed URL (`https://.../calendar/feed/:token.ics` and `webcal://...`) compatible with Apple Calendar, Outlook, and Google Calendar. Users can toggle which categories appear in the feed (`includeProjects`, `includeTasks`, `includeInvoices`, `includeMaintenance`, `includeCustom`), disable the feed, or rotate the token to immediately invalidate old URLs.
- **Google Calendar OAuth 2.0 Direct Sync**: Users authorize their Google Calendar via PKCE OAuth (`/calendar/integrations/google/connect`). Tokens are stored encrypted via AES-256-GCM in `calendar_integrations`. Clicking **Sync Now** (`POST /calendar/integrations/google/sync`) pushes up to 60 upcoming events (`-1` month to `+6` months) and tracks external event IDs in `calendar_event_sync_map` to update existing events without creating duplicates.

---

## 11. Expenses, Financial Accounting, and Audit Logs

### 11.1 Expense Tracking, Rate-Based Costing, and Ongoing Cost Plans (`/expenses`)

Records operational and project expenditures across 11 standardized categories (`MATERIALS`, `LABOUR`, `TRANSPORT`, `EQUIPMENT`, `SUBCONTRACTOR`, `UTILITIES`, `OFFICE`, `MARKETING`, `INSURANCE`, `LICENSE_PERMITS`, `MISCELLANEOUS`) and five cost types (`PURCHASE`, `SERVICE`, `RENTAL_HIRE`, `ASSET_USAGE`, `OTHER`).

- **One-Off and Rate-Based Costing**: Choose from six billing bases (`ONE_OFF`, `PER_HOUR`, `PER_DAY`, `PER_WEEK`, `PER_MONTH`, `PER_YEAR`). One-off expenses record a gross amount and date incurred; rate-based expenses calculate totals automatically from `unit_rate x quantity` (and date periods `period_start` to `period_end`), with claimable Input VAT (`vat_amount`), optional project and asset attribution (`asset_id`), vendor name, receipt/ETR reference, and **Paid** vs **Unpaid** (`payment_status`, `paid_date`) settlement tracking. Existing entries can be edited (`/expenses/:id/edit`), marked paid (`POST /expenses/:id/paid`), or deleted (`POST /expenses/:id/delete`).
- **Ongoing Cost Plans (`expense_plans`)**: For recurring hires, rentals, or subscriptions (`PER_DAY`, `PER_WEEK`, `PER_MONTH`, `PER_YEAR`), enable **Post automatically each period** with a start date and optional end date. The worker cron `cron.expensePlanAccrual` (00:10 daily + boot run) automatically posts one dated expense row per completed period (idempotently guarded by a unique index on `(plan_id, period_start)`), placing cash flow and Input VAT in the exact month earned. Plans can be edited (`/expenses/plans/:id/edit`), stopped with an end date (`POST /expenses/plans/:id/end`), or cancelled/deleted (`POST /expenses/plans/:id/delete`, preserving already-posted expenses).
- **Client Recharge & Quotation Markup**: Flagging an expense or plan as **Billable to client** and **Include in quotation** with a **Markup (%)** surfaces it directly in the new-quotation builder (`GET /expenses/quotable`) and links it via `quotation_cost_sources` once quoted.

### 11.2 Financial Accounting Dashboard (`/accounting`)

Provides period-filtered financial summaries (Today, 7 Days, This Month, Last Month, Quarter, This Year, All Time, or custom date ranges):
- **Revenue and Cash Flow KPIs**: Cash Collected, Total Invoiced, Outstanding Receivables, Operating Expenses, and Operating Cash Margin.
- **Channel Breakdown & Payment Ledger**: Revenue grouped by payment method (M-Pesa STK, M-Pesa C2B, Bank Transfer, Card, Cash, Cheque, Manual) alongside a searchable paginated payment ledger.
- **VAT Position Estimator**: Summarizes Output VAT collected on `VAT_16` invoices, separates `EXEMPT` and `NON_VAT` revenue streams, deducts claimable Input VAT from recorded expenses, and calculates Net VAT Payable / Creditable.

### 11.3 Action and Audit Logs (`/audit-logs`)

Immutable audit log recording `CREATE`, `UPDATE`, `DELETE`, `LOGIN`, `LOGOUT`, `PAYMENT`, `EXPORT`, `IMPORT`, and `SETTINGS_CHANGE` events with actor user ID, entity type and ID, description, client IP address, user-agent, and JSONB metadata. Filterable by keyword, action type, and date range (Super Admins may filter across any organization via `?tenantId=`).

---

## 12. Messaging, SMS, Push Notifications, and Preferences

### 12.1 Dual-Mode Email Delivery

- **Platform Email (`PLATFORM`)**: Sends through the platform's configured SMTP server (with `.env` fallback), metered against the tenant's monthly free email quota (`free_platform_emails_per_month`).
- **Custom SMTP (`TENANT_CUSTOM`)**: Unlimited outbound email using the tenant's own SMTP server (host, port, TLS/SSL, encrypted password, From Name/Email, Reply-To). Pooled connections (`maxConnections: 3`, TLS 1.2+), automatic transient retry, and live verification via `POST /settings/test-email`.

### 12.1.1 Email Streams, Mandatory Notices, and Unsubscribe Controls

Every outgoing email belongs to a declared stream (`PLATFORM_UPDATES`, `ACCOUNT`, `PROJECT_INVITES`, `ORG`, or `TEST`) enforced centrally by `EmailService`:

- **Mandatory Transactional & Maintenance Emails (Always Sent)**: Billing streams — **Platform account/billing (`ACCOUNT`)** and **Organization invoices, receipts, and payment reminders (`ORG`)** — plus platform **maintenance notices (`mandatory: true`)** are always delivered and carry no unsubscribe link. When a platform billing email goes to a user who is not currently subscribed to product updates, it includes a subtle **"Get product updates"** link (`/e/p/:token`) that opens a consent confirmation page before subscribing (recording explicit opt-in in `email_consents`).
- **Optional Streams (One-Click Unsubscribe)**: **Product updates / broadcasts (`PLATFORM_UPDATES`)** and **Project invitations (`PROJECT_INVITES`)** include a footer link ("Unsubscribe or choose which emails you get") pointing to `/e/p/:token` (or `/e/u/:token` for broadcasts) plus RFC 2369 / RFC 8058 `List-Unsubscribe` and `List-Unsubscribe-Post: List-Unsubscribe=One-Click` headers so Gmail, Outlook, and Apple Mail display native one-click Unsubscribe controls.
- **Recipient Controls**: On `/e/p/:token` (and under **Notifications -> Settings -> Email** for signed-in users), recipients can stop a single optional stream, stop all optional emails (`ALL`), resubscribe, or opt in to product updates (`subscribe-updates` / `unsubscribe-updates`).
- **Signed Stateless Links**: Preference links are signed via HMAC-SHA256 using `EMAIL_LINK_SECRET` (fallback `BROADCAST_LINK_SECRET`, then `SESSION_SECRET`). Links do not expire and cannot be forged; rotating the secret invalidates previously sent links.
- **Fail-Safe Suppression**: Optional emails to suppressed addresses are skipped and logged (recorded as `SUPPRESSED` in `notification_usage_logs` where applicable). If the suppression tables cannot be queried due to a database error, optional sends fail closed and retry later rather than risking an unwanted delivery.
- **Not Covered**: Admin test emails (`stream: 'TEST'`) carry no preference footer and bypass suppression checks.
- **Storage**: `email_suppressions (email, scope ALL|ACCOUNT|PROJECT_INVITES|ORG, tenant_id, source, created_at)`, `email_unsubscribes` (product updates opt-outs), and `email_consents (email, stream, user_id, source, consented_at)` for explicit product-update opt-ins.

### 12.2 Dual-Mode Meta WhatsApp Business Cloud API

- **Platform WhatsApp (`PLATFORM`)**: Sends invoice reminders and receipts through the shared platform Meta WhatsApp number (subject to monthly plan quota) with clear tenant attribution.
- **Custom WhatsApp (`TENANT_CUSTOM`)**: Unlimited sends using the tenant's own Meta Graph API Phone Number ID, Business Account ID, encrypted permanent access token, optional App Secret (for `X-Hub-Signature-256` verification), and approved utility template.
- **Webhook Delivery Receipts**: Rotating credentials at `/settings/whatsapp-webhook/rotate` generates a dedicated per-tenant callback URL (`/api/webhooks/whatsapp/tenant/:token`) and Verify Token. Meta status callbacks update `notification_usage_logs` in real time (`SENT`, `DELIVERED`, `READ`, `FAILED`).

### 12.3 SMS Gateway and Paid Platform SMS (`/settings/sms`)

- **Own Gateway (`TENANT_CUSTOM`)**: Connect any of six providers directly with encrypted credentials — **Africa's Talking**, **Texin**, **TextSMS**, **MobileSasa**, **Twilio**, or **Generic HTTP** (custom JSON/Form template with strict DNS/IP SSRF protection blocking non-HTTPS, loopback, private, and link-local addresses). Up to 10 SMS segments per message; never billed by the platform.
- **Paid Platform SMS (`PLATFORM`)**: Uses the platform's enabled SMS provider at the Super Admin's per-segment KES rate (minimum KES 1.00, default max 4 segments, unbilled credit cap default KES 5,000). Requires explicit tenant consent tied to the current `pricing_version` (if Super Admin updates the price, `pricing_version` increments and tenants must re-consent before sending). Every SMS is written to a transactional outbox (`sms_messages`) paired with an `sms.send` worker job. Failed sends are never billed; accrued charges settle automatically on the next subscription invoice or Pay-Per-Document unlock payment.
- **Encoding Optimization**: `src/services/sms/smsText.ts` normalizes smart quotes/dashes to stay within GSM-7 encoding (160 chars single / 153 chars per concatenated segment) instead of triggering UCS-2 (70 / 67 chars).

### 12.4 In-App Notifications and Firebase Web/PWA Push (`/notifications`)

Tracks 10 event categories: `PAYMENT_RECEIVED`, `RECURRING_INVOICE_SENT`, `TASK_ASSIGNED`, `TASK_DUE_REMINDER`, `PROJECT_DEADLINE_REMINDER`, `PROJECT_INVITE`, `PROJECT_PROGRESS`, `CLIENT_INVOICE`, `CLIENT_FEEDBACK`, and `SYSTEM`.

- **User Controls**: Master switch, Web Push toggle, per-type In-App vs Push switches (`SYSTEM` alerts cannot be disabled), temporary **Snooze/Mute** (`1..168` hours), and **Timezone-Aware Quiet Hours** (default `22:00`–`07:00` `Africa/Nairobi`, handling midnight wraparound). The time zone saved here is also used to show platform maintenance times in maintenance notice emails (Section 13.1).
- **FCM Delivery**: Dispatches data-only Web Push payloads to Service Worker registrations across Chrome, Edge, Firefox, Safari, and iOS 16.4+ Home Screen PWAs (plus native notification payloads for Android/iOS tokens), automatically pruning expired tokens.
- **Automated Deadline Alerts (`cron.deadlineReminders`)**: Runs hourly at `:15`, alerting assignees 1 day before task due dates and daily up to 3 days overdue, and alerting project stakeholders 7 days and 1 day before project deadlines plus up to 3 days overdue (deduplicated via `dedupe_key`).

---

## 13. Platform Super Admin Operations Handbook (`/admin`)

Access is restricted strictly to `SUPER_ADMIN` accounts (`requireSuperAdmin`).

- **Tenant Management (`/admin/tenants`)**: Provision new organizations atomically (`/admin/tenants/new`), search/filter tenants, suspend or reactivate accounts, toggle fee-exempt **Whitelisting** (`subscription_exempt`), manually adjust subscription plans or extend expiry dates, and run on-demand subscription expiry scans (`POST /admin/tenants/scan-subscriptions`).
- **Subscription Plans (`/admin/plans`)**: Create, edit, and activate/deactivate plans, including KES pricing, explicit USD overrides (`price_usd`), billing frequency/intervals, resource limits (users, projects, storage MB), and monthly free Platform Email/WhatsApp quotas.
- **Platform Payment Gateways (`/admin/payment-settings`)**: Configure Platform M-Pesa Daraja STK & C2B (including one-click Safaricom C2B URL registration), Paystack card keys & currency, PayPal Business credentials & KES/USD exchange rate (live OAuth check on save), Bank transfer details, Pay-Per-Document pricing (KES & USD), and Google OAuth 2.0 credentials.
- **Platform Messaging & SMS (`/admin/notifications`, `/admin/sms`)**: Configure Platform SMTP and Meta WhatsApp credentials, test delivery, rotate Platform WhatsApp webhook tokens, set Pay-Per-Doc free quotas, and manage all 6 Platform SMS providers, per-SMS KES rate, unbilled cap, and segment limits.
- **Email Broadcast Campaigns (`/admin/broadcasts`)**: Compose sanitized HTML campaigns with personalization tokens (`{{first_name}}`, `{{email}}`, `{{organization}}`, and `{{time:<ISO-8601 UTC>}}`, which renders that moment in each recipient's saved time zone with the UTC equivalent, or in UTC when none is saved), live audience counts (`TENANT_OWNERS`, `ALL_USERS`, `CUSTOM_ROLES` filtered by role, billing mode, plans, active status), server-rendered previews, test sends, immediate or scheduled sending, pause/resume/cancel/duplicate controls, RFC 8058 one-click unsubscribe headers (always enforced on `PROMOTION`, `ANNOUNCEMENT`, and `CHANGELOG` categories), open/click analytics, and CSV recipient exports.
- **Platform Analytics & Exports (`/admin/analytics`)**: Privacy-preserving web/app traffic metrics (no raw visitor IPs stored; uses daily rotating hashes or hashed `pm_vid` cookies only after explicit consent, plus CDN country/region headers), consent ratios, tenant resource utilization, and multi-format (`CSV`, `XLSX`, `PDF`) exports for `revenue`, `client-payments`, `tenant-usage`, and `geography` datasets (all financial exports logged in `audit_logs`).
- **Platform Maintenance and Live Health (`/admin/maintenance`)**: Schedule maintenance windows with a rich-text description, show users an in-app banner, optionally halt all create/edit/delete actions platform-wide, optionally email a chosen audience in advance, and monitor live application, server, PostgreSQL, queue, storage, and third-party integration health. See Sections 13.1 and 13.2.
- **Queue Monitoring and Error Diagnostics (`/admin/queue`, `/admin/error-logs`)**: Inspect JSON per-queue status counts and failed jobs, retry individual or all failed jobs (`POST /admin/queue/retry`), and review persistent application exceptions (`error_logs`) indexed by `ERR-xxxx-xxxx` diagnostic references.

### 13.1 Scheduled Platform Maintenance (`/admin/maintenance`)

Use a maintenance window whenever platform work may disrupt users: server moves, database migrations, upgrades, or provider changes. A window has a start and an end time. Its state is calculated from those times on every request, so no cron job is involved, and starting and ending happen on time without admin action:

| State | Condition | What users see |
|---|---|---|
| `UPCOMING` | Before the start time | Nothing, or a dismissible advance-notice banner once the notice period begins. |
| `ACTIVE` | Between the start and end times | A banner on every page that cannot be dismissed; editing is paused if **Halt all edits** is on. |
| `COMPLETED` | After the end time | Nothing. The window stays in the history list. |
| `CANCELLED` | Cancelled by an admin | Nothing. Any banner and lockdown are lifted immediately. |

**Scheduling a window** (`Platform > Maintenance > Schedule maintenance`):

| Field | Purpose |
|---|---|
| Title | Short name shown in the banner and the email (for example, "Database upgrade"). |
| Starts / Ends | Chosen in the admin's own time zone. The browser sends the exact moment in UTC, so daylight-saving changes between now and the maintenance date are handled correctly. Windows may last up to 14 days. |
| Description | Rich-text (WYSIWYG) explanation of what is changing and what users should expect. Sanitized on save with the same rules as email broadcasts. Shown under **Details** in the banner and in the email. |
| Halt all edits (read-only mode) | While the window is active, blocks every create, edit, and delete for everyone except `SUPER_ADMIN` accounts (see below). |
| Advance-notice banner | Shows a dismissible banner from 1 hour to 1 week before the start, or not at all. |
| Email users about this maintenance | Sends an email notice when the window is saved. Settings are described below. |

The admin is warned on save if the new window overlaps another scheduled window.

**Read-only mode (Halt all edits)**. Enforcement happens on the server in a global middleware (`src/middleware/platformMaintenance.ts`) that runs before every route, so it cannot be bypassed by calling URLs directly. The browser also greys out affected buttons and links, so users see the restriction before trying.

**Blocked for non-admin users:**

- All `POST`/`PUT`/`PATCH`/`DELETE` requests to app pages: creating, editing, and deleting projects, tasks, clients, quotations, invoices, expenses, team members, and settings.
- Pages whose only purpose is creating or editing (URLs ending in `/new`, `/create`, or `/edit`).
- New organization registration (`POST /auth/register`).
- Profile and password changes.
- Starting payments on the public client payment portal (`/pay/:token`).

**Still allowed:**

- Viewing every page and downloading existing documents.
- Signing in and out (`/auth/login`, `/auth/logout`, Google sign-in).
- Payment provider callbacks under `/api/*` and `/subscription/mpesa-callback`, so in-flight M-Pesa, Paystack, and PayPal payments are never lost.
- Marking notifications as read and registering push devices (`/notifications/*`).
- Email unsubscribe links (`/e/*`) and the cookie-consent choice.

A blocked form submission returns the user to the previous page with the message *"Platform maintenance is underway until <time> UTC (see the banner for your local time). Creating, editing and deleting are paused; you can still view your data."* Background (AJAX) requests receive HTTP `503` with a `Retry-After` header, an `X-Platform-Maintenance: 1` header, and a JSON body `{ "success": false, "maintenance": true, "message": "..." }`. Background jobs and scheduled tasks (recurring billing, reminders, eTIMS submission) keep running during maintenance.

**Email notice**. The notice is sent through the email broadcast pipeline as a `MAINTENANCE` category broadcast, so it is batched, retried, and reported like any other campaign. A link to its delivery report appears in the maintenance list.

- **Audience**: All users, organization owners, or selected roles, with the same billing-mode, plan, suspended-organization, and client-portal filters as broadcasts. A live recipient count is shown.
- **Unsubscribed users**: By default the email respects platform-update unsubscribes. Tick **Essential notice** to reach unsubscribed users as well (appropriate for maintenance that halts editing).
- **Content**: A greeting, a summary table (start, end, duration, and impact: "read-only" or "keep working as normal"), then the admin's description. The default subject is "Scheduled maintenance: <title>" and can be changed.
- **Time zones**: Start and end times appear in each recipient's time zone saved under notification preferences, with the UTC equivalent, for example "Wed, 16 Dec 2026, 22:00 GMT+3 (Africa/Nairobi) · 19:00 UTC". Recipients with no saved time zone see UTC.
- **Preview and test**: **Preview email** renders the exact email; **Test** sends it to any address.
- **Updates**: Editing a window that has already been emailed offers **Email the updated details again**, which sends an "Updated:" notice. The envelope action in the list resends the current details at any time.

**Managing windows** from the list:

| Action | Available when | Effect |
|---|---|---|
| Edit | Upcoming or active | Change any field. The start time of an active window cannot be changed. |
| Start now | Upcoming | Moves the start time to now. If edits are halted, the lockdown begins immediately. |
| End now | Active | Moves the end time to now, lifting the banner and any lockdown. |
| Extend | Upcoming or active | Pushes the end time back by 15 minutes to 4 hours. |
| Send / resend email | Upcoming or active, email enabled | Queues the email notice to the configured audience. |
| Cancel | Upcoming or active | Removes the banner and lockdown. Users who were emailed are **not** notified automatically; send a broadcast if needed. |
| Delete | Completed or cancelled | Removes the window from the history. |

Every create, edit, and action is recorded in `audit_logs` with entity type `PLATFORM_MAINTENANCE`.

**Propagation**. Each web process caches the live maintenance state for 15 seconds (`MAINTENANCE_CACHE_TTL_MS`), so changes reach every server within that time. Pages that were open when a lockdown started check `GET /platform-status` every minute and unlock themselves when the admin ends or cancels the window early, or when the end time passes.

> **NOTE:** Run `npm run db:migrate` after deploying this feature to create the `platform_maintenance_windows` table. Until then the feature stays inactive and the platform runs normally.

### 13.2 Platform Health Overview (`/admin/maintenance` and `GET /admin/maintenance/health`)

The maintenance console includes a live **Platform Health** dashboard powered by `PlatformHealthService` (`GET /admin/maintenance/health`). All checks run in parallel with individual timeouts so one slow external provider never blocks the rest, and no secrets or credentials are ever returned in the report.

| Monitored Area | Metrics and Thresholds | Caching / Refresh Behavior |
|---|---|---|
| Application & PM2 | Package version, Node.js version, environment, process uptime, RSS/heap memory, event loop lag (`warn` if p99 > 500 ms), and `pm2 jlist` status, CPU, memory, and restart counts for every `pm-erp-*` process (`down` if any process is not `online`). | Evaluated per report snapshot (cached 20 seconds). |
| Host Server | Hostname, OS/kernel, uptime, CPU core count and 1/5/15-min load % (`warn` >= 100%, `down` >= 200%), Linux `MemAvailable` RAM % (`warn` >= 85%, `down` >= 95%), disk usage %, inode %, and workspace writability check. | Evaluated per report snapshot (cached 20 seconds). |
| PostgreSQL Database | Live query ping latency (`warn` > 200 ms, `down` > 1000 ms), PostgreSQL version, database size, server connection utilization vs `max_connections` (`warn` >= 80%, `down` >= 95%), and `pg` pool `total`/`idle`/`waiting` counts (`warn` if `waiting` > 5). | Evaluated per report snapshot (cached 20 seconds). |
| Background Queue & Scheduler | Pending, running, failed (24h and total) job counts, oldest pending job age (`warn` > 5 min, `down` > 30 min), and scheduler heartbeat freshness via `cron.broadcasts` (`down` if > 5 min stale or absent). | Evaluated per report snapshot (cached 20 seconds). |
| Object Storage | Cloudflare R2 bucket total bytes, object count (up to 50k objects), and listing latency (`warn` > 15 s), or local `public/uploads` file/byte usage when R2 is disabled. | Cached 10 minutes; refreshed on `?refresh=1`. |
| Third-Party Integrations (9 checks) | Live authenticated probes for **Platform SMTP**, **M-Pesa Daraja OAuth**, **Paystack API**, and **PayPal OAuth** (`warn` if > 4 s), plus status/telemetry checks for **Meta WhatsApp** (webhook verification & last event), **SMS Gateways** (enabled providers, last test, 24h failure rate), **Firebase Push**, **Google Sign-In OAuth**, and **KRA eTIMS** (7-day pending/failed queue). | Live provider checks cached 5 minutes; clicking **Refresh** (`?refresh=1`) forces fresh probes (throttled server-side to at most once every 15 seconds). |

Overall platform status reports `down` when PostgreSQL is unreachable, or otherwise the worst non-`off` status across all monitored components (`ok`, `warn`, `down`).

---

## 14. Database Schema, Background Worker, and Scheduled Jobs Reference

### 14.1 PostgreSQL Schema Overview (60 Tables)

Production schema management uses `src/models/schema.sql` plus 29 idempotent TypeScript migrations orchestrated in strict dependency order by `src/scripts/migrate.ts` (`prisma/schema.prisma` is retained only as a legacy baseline). All tenant-scoped tables carry a `tenant_id` foreign key with `ON DELETE CASCADE`.

| Domain | Tables | Notable Constraints and Design Details |
|---|---|---|
| Platform & Subscriptions | `subscription_plans`, `platform_payment_settings` (singleton `'default'`), `tenant_subscriptions`, `subscription_invoices`, `subscription_reminder_logs`, `tenant_payment_cards`, `subscription_card_charge_attempts`, `document_unlock_payments`, `platform_mpesa_c2b_transactions` | `tenant_subscriptions.tenant_id` UNIQUE; `subscription_reminder_logs` UNIQUE `(subscription_id, sent_date)`; partial unique active `(tenant_id, authorization_code)` on `tenant_payment_cards`; `subscription_invoices` includes `sms_charges_amount` & `sms_charges_count`. |
| Tenants & Auth | `tenants`, `users`, `user_sessions` | `tenants.slug` UNIQUE; `users.email` UNIQUE; partial UNIQUE `users.google_id`; nullable `users.tenant_id` for `SUPER_ADMIN` and invited external guests; `users.permissions` JSONB & `project_scope`. |
| CRM, Projects, Assets & Collaboration | `clients`, `projects`, `project_members`, `tasks`, `project_documents`, `project_invites`, `project_activity`, `project_client_feedback`, `assets`, `asset_assignments`, `asset_imports` | `projects` UNIQUE `(tenant_id, code)`; `tasks` self-FK `depends_on_task_id` with cycle checks; `assets` partial UNIQUE `(tenant_id, lower(btrim(asset_tag)))` and `serial_number`; `asset_assignments` partial UNIQUE open row `WHERE assigned_to IS NULL`; PostgreSQL trigger `trg_clients_link_assets` auto-links pending client equipment; `asset_imports` stores 24h validated import previews. |
| Billing, Costing & Accounting | `quotations`, `quotation_items`, `quotation_cost_sources`, `invoices`, `invoice_items`, `payments`, `mpesa_c2b_transactions`, `expenses`, `expense_plans`, `team_payouts`, `maintenance_schedules` | Nullable `client_id` + inline `recipient_*` and `doc_payment_*` columns; `invoices.public_token` UNIQUE + `etims_*` fields; `expenses` unique `(plan_id, period_start)` prevents double accrual and optional `asset_id` FK; `quotation_cost_sources` unique `(quotation_id, expense_id/plan_id)` prevents double quoting. |
| Calendar | `calendar_events`, `calendar_feeds`, `calendar_integrations`, `calendar_event_sync_map` | `calendar_feeds` UNIQUE `(tenant_id, user_id)` & `token`; `calendar_integrations` encrypted Google OAuth tokens; `calendar_event_sync_map` UNIQUE `(integration_id, source_type, source_id)`. |
| Messaging, SMS & Push | `notification_usage_logs`, `platform_sms_settings` (`id=1`), `platform_sms_providers`, `tenant_sms_settings`, `sms_messages`, `email_broadcasts`, `email_broadcast_recipients`, `email_broadcast_clicks`, `email_unsubscribes`, `email_suppressions`, `email_consents`, `user_notifications`, `push_device_tokens`, `user_notification_preferences` | `sms_messages` transactional outbox with billing status (`NOT_BILLABLE`, `PENDING`, `RESERVED`, `BILLED`, `WAIVED`); `email_consents` PK `(email, stream)` records explicit product-update opt-ins; `user_notifications` partial UNIQUE `(user_id, dedupe_key)`; `push_device_tokens.token` UNIQUE. |
| Queue, Security & Ops | `background_jobs`, `scheduled_job_runs`, `rate_limit_buckets` (`UNLOGGED`), `audit_logs`, `error_logs`, `analytics_page_views`, `analytics_consent_events`, `platform_maintenance_windows` | `background_jobs` partial claim index `(queue, priority DESC, run_at) WHERE status='PENDING'`, partial UNIQUE `dedupe_key`, aggressive autovacuum (`0.02`); `scheduled_job_runs` PK `(task, slot)`; `platform_maintenance_windows` CHECK `ends_at > starts_at`, `notice_hours` 0..336, nullable FK `email_broadcast_id`. |

### 14.2 Durable Background Job Queue (`dist/worker.js`)

The worker uses PostgreSQL `FOR UPDATE SKIP LOCKED` for contention-free batch claiming and `LISTEN/NOTIFY` over `DATABASE_DIRECT_URL` for sub-second wake-ups (with a `2000 ms` poll fallback). Completed jobs are deleted immediately. Failed transient jobs retry with exponential backoff (`15s * 2^(attempt-1)`, capped at 1 hour with +/-20% jitter); `PermanentJobError` marks a job `FAILED` without retry. Running workers emit heartbeats every `30s`, and a reaper reclaims crashed jobs whose `locked_at` exceeds `120s`.

| Queue Name | Default Concurrency | Env Rate Limit Variable | Job Handlers & Max Attempts |
|---|---|---|---|
| `email` | `5` (`QUEUE_EMAIL_CONCURRENCY`) | `QUEUE_EMAIL_RATE_PER_SEC` | `email.platform` (6 attempts, prio 5), `email.projectInvite` (6 attempts, prio 8) |
| `messaging` | `3` (`QUEUE_MESSAGING_CONCURRENCY`) | `QUEUE_MESSAGING_RATE_PER_SEC` | `receipt.auto` (1 attempt, prio 5), `receipt.manual` (1 attempt, prio 10), `invoice.reminder` (1 attempt, prio 10) — single-attempt to prevent duplicate client deliveries; alerts requester via in-app `SYSTEM` notification on failure |
| `notifications` | `10` (`QUEUE_NOTIFICATIONS_CONCURRENCY`) | None | `notify.paymentReceived`, `notify.taskAssigned`, `notify.projectInvite`, `notify.projectProgress`, `notify.clientFeedback`, `notify.recurringInvoiceSent` (3 attempts each) |
| `scheduled` | `2` (`QUEUE_SCHEDULED_CONCURRENCY`) | None | All 10 `cron.*` tasks (1 attempt; housekeeping and `cron.expensePlanAccrual` get 2 attempts) |
| `sms` | `5` (`QUEUE_SMS_CONCURRENCY`) | `QUEUE_SMS_RATE_PER_SEC` | `sms.send` (5 attempts, prio 5) |
| `broadcast` | `1` (`QUEUE_BROADCAST_CONCURRENCY`) | `QUEUE_BROADCAST_RATE_PER_SEC` | `broadcast.start` (3 attempts), `broadcast.sendBatch` (5 attempts; batches of 25 recipients) |

### 14.3 Automated Cron Schedule (`src/workers/scheduler.ts`)

Cron ticks atomically claim `(task, minuteSlot)` in `scheduled_job_runs` and enqueue jobs with `dedupeKey: 'cron:<job>'`, preventing double execution across multiple workers or overlapping runs.

| Job Name | Cron Expression | Schedule | Runs on Boot | Operational Responsibility |
|---|---|---|---|---|
| `cron.recurringBilling` | `5 0 * * *` | Daily 00:05 | No | Generates due recurring maintenance invoices and dispatches notifications. |
| `cron.dueInvoiceReminders` | `30 8 * * *` | Daily 08:30 | No | Sweeps due and overdue automated invoices and sends reminders. |
| `cron.subscriptionChecks` | `0 * * * *` | Hourly (:00) | Yes (+15s) | Sends 3-day expiry reminders, executes Paystack auto-renewals, and enforces expired read-only status. |
| `cron.etimsQueue` | `*/5 * * * *` | Every 5 min | No | Submits queued/failed KES invoices to KRA eTIMS OSCU (up to 6 attempts) and recovers stale locks. |
| `cron.deadlineReminders` | `15 * * * *` | Hourly (:15) | No | Dispatches task due and project deadline in-app/push alerts. |
| `cron.notificationHousekeeping` | `40 3 * * *` | Daily 03:40 | No | Purges `user_notifications` older than 90 days and stale `push_device_tokens` older than 270 days. |
| `cron.smsSweep` | `*/5 * * * *` | Every 5 min | No | Expires stale SMS, re-queues stuck outbox entries, and releases orphaned billing reservations. |
| `cron.broadcasts` | `* * * * *` | Every minute | Yes (+15s) | Launches scheduled email broadcasts when due and resumes stalled `SENDING` campaigns. |
| `cron.expensePlanAccrual` | `10 0 * * *` | Daily 00:10 | Yes (+15s) | Posts completed billing periods of active `expense_plans` into `expenses` idempotently (2 max attempts). |
| `cron.queueHousekeeping` | `20 4 * * *` | Daily 04:20 | No | Purges `FAILED` jobs > 30 days, `scheduled_job_runs` > 14 days, and `rate_limit_buckets` > 1 hour. |

---

## 15. Installation, Deployment, Scaling, and Security Operations

### 15.1 Prerequisites and Environment Configuration

**Prerequisites**: Node.js 20+ (tested on Node 24 LTS), npm, PostgreSQL 14+, Google Chrome / Chromium (optional for headless Chrome PDF/Gantt rendering; `pdfkit` fallback works without Chrome), PM2 (`npm i -g pm2`), Nginx, and optionally PgBouncer and Cloudflare R2.

Copy `.env.example` to `.env` (local) or `.env.production` (`chmod 600`, never committed to Git) and configure these variable groups:

| Category | Key Environment Variables | Notes |
|---|---|---|
| Application | `NODE_ENV`, `PORT`, `APP_NAME`, `APP_URL`, `TRUSTED_ORIGINS` | `APP_URL` must use `https://` in production. |
| Database | `DATABASE_URL`, `DATABASE_DIRECT_URL`, `WEB_DB_POOL_MAX`, `WORKER_DB_POOL_MAX` | When using PgBouncer, point `DATABASE_URL` to `:6432` and keep `DATABASE_DIRECT_URL` on PostgreSQL `:5432`. |
| Initial Super Admin | `SUPER_ADMIN_EMAIL`, `SUPER_ADMIN_PASSWORD`, `SUPER_ADMIN_FIRST_NAME`, `SUPER_ADMIN_LAST_NAME`, `SUPER_ADMIN_PHONE` | Consumed by `db:deploy:init` / `db:clean`. Change password after first login and remove from env. |
| Secrets & Security | `SESSION_SECRET`, `EMAIL_LINK_SECRET`, `JWT_SECRET`, `ENCRYPTION_KEY`, `ENCRYPTION_IV`, `STRICT_SECURITY_CHECKS`, `RATE_LIMIT_WRITES_PER_MIN`, `RATE_LIMIT_MESSAGES_PER_MIN`, `RATE_LIMIT_IMPORTS_PER_10MIN`, `RATE_LIMIT_EXPORTS_PER_10MIN` | Generate `SESSION_SECRET`, `EMAIL_LINK_SECRET`, and `ENCRYPTION_KEY` (>= 32 chars) via `crypto.randomBytes(48).toString('hex')`. `EMAIL_LINK_SECRET` signs preference links (falls back to `BROADCAST_LINK_SECRET`, then `SESSION_SECRET`). Set `STRICT_SECURITY_CHECKS=true` in production. |
| Worker & Scaling | `START_EMBEDDED_WORKER`, `WORKER_QUEUES`, `WORKER_RUN_SCHEDULER`, `WEB_INSTANCES`, `WORKER_INSTANCES`, `QUEUE_*_CONCURRENCY`, `QUEUE_*_RATE_PER_SEC`, `SMTP_POOL_MAX_CONNECTIONS`, `MAINTENANCE_CACHE_TTL_MS` | PM2 sets `START_EMBEDDED_WORKER=false` on web instances and runs `pm-erp-worker` separately. `MAINTENANCE_CACHE_TTL_MS` (default `15000`) controls how quickly maintenance changes reach every web instance. |
| Storage & Uploads | `UPLOAD_DIR`, `MAX_FILE_SIZE`, `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET_NAME`, `R2_PUBLIC_URL` | Falls back to local `public/uploads/` if R2 keys are omitted. |
| Integrations (Fallback / Push) | `SMTP_*`, `DARAJA_*`, `PAYPAL_*`, `AT_*`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_CALLBACK_URL`, `FIREBASE_*`, `FIREBASE_WEB_*` | Most platform payment/messaging/OAuth credentials can also be managed live via `/admin/*` (encrypted in PostgreSQL). |

### 15.2 Database Initialization, Build, Testing, and PM2 Deployment

```bash
# 1. Install dependencies
npm ci

# 2. Fresh production database initialization (creates DB if missing, runs all 29 migrations,
#    seeds the 3 baseline plans and initial SUPER_ADMIN account)
npm run db:deploy:init

#    OR apply migrations to an existing live database safely (idempotent)
npm run db:migrate

#    OR seed demo data for local development (Acme Engineering Ltd + 5 role users)
npm run db:seed

# 3. Compile TypeScript, copy EJS views, and build Webpack obfuscated/minified public assets
npm run build

# 4. Run the Jest verification suite (architecture boundaries, asset obfuscation, tax,
#    webhooks, collaboration, SMS, notifications, and credential isolation)
npm test

# 5. Start or perform zero-downtime reload in production via PM2
npm run pm2:start
pm2 reload ecosystem.config.js --env production
```

**PM2 Process Sizing (`ecosystem.config.js`)**:
- `pm-erp-saas`: `./dist/app.js`, `cluster` mode (`WEB_INSTANCES`, default `2`), `START_EMBEDDED_WORKER=false`, `DB_POOL_MAX=15`, `max_memory_restart: 1G`, `kill_timeout: 30000`.
- `pm-erp-worker`: `./dist/worker.js`, `fork` mode (`WORKER_INSTANCES`, default `1`), `DB_POOL_MAX=10`, `max_memory_restart: 1536M` (sized for headless Chrome PDF rendering), `kill_timeout: 30000`.
- Keep `(WEB_INSTANCES x WEB_DB_POOL_MAX) + (WORKER_INSTANCES x WORKER_DB_POOL_MAX)` below PostgreSQL `max_connections` (or deploy PgBouncer).

### 15.3 Three-Layer Scaling and Edge Protection (`deploy/`)

Install layers independently from the project root on the production server (see `deploy/README.md` for full details):

1. **Nginx (`sudo bash deploy/nginx/apply-nginx.sh`)**: Restores visitor real IP behind Cloudflare (`CF-Connecting-IP`), validates with `nginx -t` with automatic rollback, enforces `20 req/s` (burst 60), `20 req/min` on login/register POSTs, and 60 concurrent connections per visitor while exempting `/api/*` and `/subscription/mpesa-callback`.
2. **Cloudflare Edge (`node deploy/cloudflare/apply-rate-limits.js --zone <domain> --plan free --apply`)**: Installs `[pm-erp]` tagged rate-limiting rulesets at Cloudflare's edge (150 req/10s on Free plan; adds login/register rule on Pro/Business), excluding webhooks. Restrict origin port 443 to Cloudflare IPs where appropriate.
3. **PgBouncer (`sudo bash deploy/pgbouncer/setup-pgbouncer.sh`)**: Runs `scram-sha-256` transaction pooling on `127.0.0.1:6432` capped at `max_db_connections = 60` (`max_client_conn = 2000`). Update `DATABASE_URL` in `.env.production` to `:6432`, keep `DATABASE_DIRECT_URL` on `:5432`, and run `pm2 reload ecosystem.config.js --env production`.

### 15.4 Security Architecture Summary

> **SECURITY:** Never change `ENCRYPTION_KEY` on a live production database without first re-encrypting stored ciphertext columns. Rotating the key directly renders all stored tenant/platform Daraja, Paystack, PayPal, SMTP, WhatsApp, SMS, eTIMS, and Google Calendar credentials unreadable.

- **Encryption at Rest (`src/utils/crypto.ts`)**: AES-256-GCM authenticated encryption with per-record random 96-bit IVs and 128-bit auth tags (`enc:v1:<iv>:<tag>:<ciphertext>`), key derived via SHA-256 of `ENCRYPTION_KEY`.
- **Startup Configuration Checks (`src/config/securityChecks.ts`)**: Flags missing, short (< 32 chars), or repository-default `SESSION_SECRET`, `ENCRYPTION_KEY`, and `SUPER_ADMIN_PASSWORD`, plus non-HTTPS `APP_URL` in production; halts startup when `STRICT_SECURITY_CHECKS=true`.
- **Content Security Policy and View Hygiene**: Helmet enforces `scriptSrcAttr: ["'none'"]`, strict origin allowlists for PayPal/Paystack/Firebase/CDN scripts, and zero inline scripts/styles across all EJS templates.
- **Upload Magic-Byte & Spreadsheet Hardening (`src/utils/fileSignature.ts`, `src/utils/spreadsheetImport.ts`)**: Every file upload (`logo`, project `document`, payment `proofDocument`, and bulk asset `spreadsheet`) passes through `verifyUpload()`, inspecting the buffer's real leading magic bytes (`%PDF-`, PNG/JPEG/GIF/WebP, ZIP/OLE, SVG/UTF-8 text) so renamed executables or HTML cannot spoof MIME types. Bulk spreadsheet imports additionally enforce `.csv`/`.xlsx`-only allow-lists, 5 MB / 5,000-row / 60 MB-unzipped zip-bomb limits, `vbaProject.bin` macro rejection, formula-disabled SheetJS `0.20.3` parsing, allow-listed `Object.create(null)` header mapping (preventing prototype pollution), and CSV formula-injection neutralization.
- **CSRF, SSRF, and Webhook Hardening**: Fetch Metadata + Origin CSRF guard (`crossSiteRequestGuard`), Paystack HMAC-SHA512 verification on `rawBody`, Meta WhatsApp URL token + encrypted verify token + `X-Hub-Signature-256`, Daraja C2B 192-bit timing-safe webhook tokens + anti-spoofing C2B ledger checks, DNS/IP SSRF blocking on Generic HTTP SMS gateways, and offline-locked Puppeteer PDF rendering.

---

## 16. Troubleshooting, Backup, and Maintenance Playbook

### 16.1 Common Issues and Remediation

| Symptom / Error | Likely Cause | Resolution |
|---|---|---|
| Server refuses to start with `Insecure configuration` | `STRICT_SECURITY_CHECKS=true` with missing, short, or default `SESSION_SECRET` / `ENCRYPTION_KEY` or `http://` `APP_URL` | Generate 48-byte random hex secrets in `.env.production` and set `APP_URL=https://...`. |
| Background jobs sit in `PENDING` or wake slowly | `pm-erp-worker` stopped, OR `DATABASE_DIRECT_URL` points to PgBouncer `:6432` (which drops `LISTEN` sessions in transaction pooling mode) | Verify `pm2 status pm-erp-worker`; ensure `DATABASE_DIRECT_URL` connects directly to PostgreSQL `:5432` and inspect `GET /admin/queue`. |
| Gantt `PDF`/`PNG`/`JPEG` export returns `503` or PDFs fall back to basic styling | Chrome/Chromium binary missing or sandbox flags blocked on host | Install `google-chrome` / `chromium`, ensure worker has `1536M` RAM limit, and check `./logs/pm2-worker-error.log`. |
| Safaricom rejects M-Pesa C2B URL registration | Registration payload used a URL containing the reserved word `mpesa` or non-HTTPS URL | Use the primary `/api/payments/c2b/:token/validate` and `/confirm` URLs (auto-generated by `/settings/register-c2b` and `/admin/payment-settings/register-c2b`) over valid HTTPS. |
| Paystack webhook returns `401 Invalid webhook signature` | `cardSecretKey` mismatch, placeholder key saved, or reverse proxy altered raw JSON payload | Confirm live Paystack Secret Key in `/admin/payment-settings` matches the Paystack dashboard webhook secret. |
| Meta WhatsApp webhook verification returns `403` | Verify Token or URL token mismatch | Rotate credentials at `/settings/whatsapp-webhook/rotate` (or `/admin/notifications/whatsapp-webhook/rotate`) and paste exact Callback URL and Verify Token into Meta Developers. |
| KRA eTIMS invoices stay `FAILED` or show no QR code | Invalid/placeholder KRA PIN, non-KES invoice (`SKIPPED`), wrong item class code, or OSCU device not initialized | Verify eTIMS status is `ACTIVE` under `/settings`, check KRA error message on invoice detail, fix config, and click Retry eTIMS (`POST /invoices/:id/etims/retry`). |
| Clients receive HTTP `429` behind Cloudflare | Nginx missing Cloudflare real-IP restoration, causing all traffic to share Cloudflare edge IP | Run `sudo bash deploy/nginx/apply-nginx.sh` to install `pmerp-cloudflare-realip.conf` and verify `grep ' 429 ' /var/log/nginx/projects-access.log`. |
| Users report "Platform maintenance is underway" and cannot save changes | A maintenance window with **Halt all edits** is active (possibly still running because its end time was set later than the work took) | Open `/admin/maintenance` and click **End now**, or **Extend** if work is still in progress. Changes reach all servers within 15 seconds. |
| Maintenance banner never appears | `platform_maintenance_windows` table missing (migration not run), or advance notice set to "No advance banner" for an upcoming window | Run `npm run db:migrate`; check the window's state and notice setting at `/admin/maintenance`. |
| Failed jobs accumulating in `background_jobs` | Downstream SMTP, WhatsApp, or SMS outage | Inspect `/admin/queue` for `last_error`, resolve provider credentials/network issue, and invoke `POST /admin/queue/retry`. |

### 16.2 Backup, Monitoring, and Routine Maintenance

- **PostgreSQL Backups**: Schedule automated daily `pg_dump --format=custom` logical backups (plus WAL archiving if point-in-time recovery is required) stored off-server and encrypted. Test restores periodically to a staging database.
- **Object Storage Backups**: Enable Cloudflare R2 bucket versioning/lifecycle policies or periodic replication; if running with local disk fallback, back up `public/uploads/` alongside PostgreSQL.
- **Configuration Backups**: Back up `.env.production` (especially `ENCRYPTION_KEY` and `SESSION_SECRET`) inside an enterprise secrets manager — loss of `ENCRYPTION_KEY` prevents decrypting tenant payment and messaging credentials even from a valid database backup.
- **Health and Log Monitoring**: Poll `GET /health` externally (expects HTTP `200 { "status": "ok" }`), review the live **Platform Health Overview** at `/admin/maintenance` (`GET /admin/maintenance/health`) for PM2, server resource, PostgreSQL, queue, storage, and integration diagnostics, monitor PM2 memory/restarts (`pm2 status`, `pm2 logs`), review `/admin/error-logs` for `ERR-xxxx-xxxx` spikes, and monitor `/admin/queue` for growing `FAILED` counts.
- **Safe Upgrades**: For upgrades that change the database or may interrupt users, first schedule a platform maintenance window at `/admin/maintenance` (with **Halt all edits** on and an email notice sent in advance), so no records are changed mid-migration. Then pull updated code, run `npm ci`, run `npm run db:migrate`, run `npm run build`, verify `npm test`, and execute `pm2 reload ecosystem.config.js --env production` for zero-downtime deployment.
