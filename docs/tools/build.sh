#!/usr/bin/env bash
# ══════════════════════════════════════════════════════════════════════
# Rebuild the Word (.docx) and PDF versions of the project documentation
# from their Markdown sources in docs/, then audit the results.
#
#   docs/tools/build.sh            # all documents
#   docs/tools/build.sh manual     # System_Manual only
#   docs/tools/build.sh api        # API_Documentation only
#   docs/tools/build.sh blueprint  # System_Architecture_and_Design_Blueprint only
#   docs/tools/build.sh --diagrams # re-render diagrams/*.svg to PNG first
#
# Requires: python3 with python-docx, Node.js with the project's
# node_modules installed (puppeteer-core), and Google Chrome
# (override its location with CHROME_PATH).
# ══════════════════════════════════════════════════════════════════════
set -euo pipefail

TOOLS="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DOCS="$(cd "$TOOLS/.." && pwd)"
BUILD="$TOOLS/.build"
DIAGRAMS="$TOOLS/diagrams"
mkdir -p "$BUILD"

WHICH="all"
for arg in "$@"; do
  case "$arg" in
    --diagrams) node "$TOOLS/render_diagrams.js" ;;
    manual|api|blueprint|all) WHICH="$arg" ;;
    *) echo "Unknown argument: $arg" >&2; exit 2 ;;
  esac
done

# build <md basename> <html name> <title> <subtitle> <header title> <classification> <audience> <summary> <scope note>
build() {
  local name="$1" html="$2" title="$3" subtitle="$4" header="$5" classification="$6" audience="$7" summary="$8" scope="$9"
  python3 -I "$TOOLS/build_docx.py" \
    --md "$DOCS/$name.md" --out "$DOCS/$name.docx" --diagrams "$DIAGRAMS" \
    --title "$title" --subtitle "$subtitle" --header-title "$header" \
    --classification "$classification" --audience "$audience" \
    --summary "$summary" --scope-note "$scope"
  node "$TOOLS/build_pdf.js" \
    --md "$DOCS/$name.md" --out "$DOCS/$name.pdf" --diagrams "$DIAGRAMS" \
    --title "$title" --subtitle "$subtitle" --headerTitle "$header" \
    --classification "$classification" --audience "$audience" \
    --summary "$summary" --scopeNote "$scope" --htmlOut "$BUILD/$html"
}

if [[ "$WHICH" == "all" || "$WHICH" == "manual" ]]; then
  build "System_Manual" "system_manual.html" \
    "PM & ERP SaaS System Manual" \
    "Architecture, User Guide, Administration Handbook, Integrations, and Operations Reference" \
    "PM & ERP SaaS — System Manual" \
    "System Manual & Operations Guide" \
    "Organization Owners, Project Managers, Accountants, Team Members, Invited Clients, Platform Super Administrators, and DevOps Engineers" \
    "End-to-end operational manual and user handbook for PM & ERP SaaS (pm-erp-saas v1.0.0). Covers multi-tenant architecture, user roles and 11-module RBAC, project execution and Gantt charts, Project Assets and equipment custody tracking, quote-to-cash invoicing, enhanced expense costing and ongoing cost plans, KRA eTIMS compliance, M-Pesa/Paystack/PayPal gateways, recurring retainers, calendar sync, messaging, email preferences and Web Push, Super Admin console, scheduled platform maintenance, live health monitoring, background queues, scaling, and troubleshooting." \
    "Reflects the verified architecture, database schema, background workers, security controls, and user workflows of pm-erp-saas v1.0.0. Always consult .env.example for environment templates and store production secrets exclusively in chmod-600 .env.production."
fi

if [[ "$WHICH" == "all" || "$WHICH" == "api" ]]; then
  build "API_Documentation" "api_doc.html" \
    "PM & ERP SaaS API Documentation" \
    "Complete HTTP, JSON API, File Export, and External Webhook Technical Reference" \
    "PM & ERP SaaS — API Documentation" \
    "Technical API Reference" \
    "Backend and Frontend Developers, Integration Partners, Payment Gateway Administrators, QA and DevOps Engineers" \
    "Authoritative HTTP and webhook interface reference for PM & ERP SaaS (pm-erp-saas v1.0.0). Covers session authentication, multi-tenant isolation, 11-module RBAC, CSRF, magic-byte upload verification, platform maintenance lockdown and rate-limiting rules, Safaricom M-Pesa Daraja, Paystack, and Meta WhatsApp webhooks, Project Assets CRUD and bulk import/export, Expense Plans and quotable cost APIs, interactive JSON APIs, email preferences, file export endpoints, and platform Super Admin and health monitoring endpoints." \
    "Derived directly from production route, middleware, controller, and service definitions in pm-erp-saas v1.0.0. All credential fields use placeholders; never embed live production secrets in documentation or client code."
fi

if [[ "$WHICH" == "all" || "$WHICH" == "blueprint" ]]; then
  build "System_Architecture_and_Design_Blueprint" "blueprint_doc.html" \
    "System Architecture, Backend & Design System Blueprint" \
    "Reusable Reference Architecture, Backend Patterns, Security Controls, API Integrations, and Paper-and-Ink UI Design System" \
    "System Architecture & Design System Blueprint" \
    "Architecture & Design System Blueprint" \
    "Software Architects, Full-Stack Engineers, Frontend & UI/UX Designers, Security Engineers, and DevOps Teams" \
    "Authoritative, reusable engineering and visual design blueprint distilled from PM & ERP SaaS (pm-erp-saas v1.0.0). Documents the complete system topology, zero-Redis PostgreSQL architecture, layered Node.js/TypeScript backend, 6-layer defense-in-depth security model, 15+ third-party API integrations, software design patterns, IBM Plex typography, Unicons iconography, Paper-and-Ink light/dark color tokens, component anatomy, Webpack obfuscation pipeline, and step-by-step replication guide for future applications." \
    "Extracted directly from verified production source code, CSS design tokens, middleware pipelines, and deployment scripts in pm-erp-saas v1.0.0. All environment keys and integration secrets are represented solely by safe placeholders."
fi

# The audit checks all documents, so it needs the intermediate HTML files.
if [[ -f "$BUILD/system_manual.html" && -f "$BUILD/api_doc.html" && -f "$BUILD/blueprint_doc.html" ]]; then
  python3 -I "$TOOLS/audit_docs.py"
else
  echo "Skipping audit: run 'docs/tools/build.sh' (all documents) once to produce all HTML files."
fi
