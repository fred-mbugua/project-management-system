#!/usr/bin/env bash
# ══════════════════════════════════════════════════════════════════════
# Install and configure PgBouncer in front of PostgreSQL (Ubuntu).
# Idempotent: safe to re-run. Does not change the application: switch
# the app over afterwards (instructions are printed at the end).
#
#   sudo bash deploy/pgbouncer/setup-pgbouncer.sh [db_user] [db_name]
#   defaults: databaseadmin pm_erp_saas
# ══════════════════════════════════════════════════════════════════════
set -euo pipefail

DB_USER="${1:-databaseadmin}"
DB_NAME="${2:-pm_erp_saas}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

if [[ $EUID -ne 0 ]]; then
  echo "Run with sudo: sudo bash $0 $*" >&2
  exit 1
fi
if [[ ! "$DB_USER" =~ ^[A-Za-z0-9_]+$ || ! "$DB_NAME" =~ ^[A-Za-z0-9_]+$ ]]; then
  echo "db_user and db_name may only contain letters, digits and underscores." >&2
  exit 1
fi

echo "==> Installing PgBouncer"
if ! command -v pgbouncer >/dev/null 2>&1; then
  apt-get update -qq
  DEBIAN_FRONTEND=noninteractive apt-get install -y -qq pgbouncer
fi
pgbouncer --version | head -1

echo "==> Reading the SCRAM secret for role '$DB_USER' (the password itself is never read)"
SECRET="$(sudo -u postgres psql -XAt -v ON_ERROR_STOP=1 -v u="$DB_USER" <<'SQL'
SELECT rolpassword FROM pg_authid WHERE rolname = :'u';
SQL
)"
if [[ "$SECRET" != SCRAM-SHA-256* ]]; then
  echo "Role '$DB_USER' has no SCRAM-SHA-256 password. Set password_encryption = 'scram-sha-256'" >&2
  echo "in postgresql.conf and reset the role's password, then re-run this script." >&2
  exit 1
fi

echo "==> Writing /etc/pgbouncer/userlist.txt"
umask 077
printf '"%s" "%s"\n' "$DB_USER" "$SECRET" > /etc/pgbouncer/userlist.txt
chown postgres:postgres /etc/pgbouncer/userlist.txt
chmod 600 /etc/pgbouncer/userlist.txt

echo "==> Writing /etc/pgbouncer/pgbouncer.ini"
if [[ -f /etc/pgbouncer/pgbouncer.ini && ! -f /etc/pgbouncer/pgbouncer.ini.orig ]]; then
  cp -p /etc/pgbouncer/pgbouncer.ini /etc/pgbouncer/pgbouncer.ini.orig
fi
sed "s/__DB_NAME__/${DB_NAME}/g" "$SCRIPT_DIR/pgbouncer.ini" > /etc/pgbouncer/pgbouncer.ini
chown postgres:postgres /etc/pgbouncer/pgbouncer.ini
chmod 640 /etc/pgbouncer/pgbouncer.ini

echo "==> Starting PgBouncer"
systemctl enable pgbouncer >/dev/null
systemctl restart pgbouncer
sleep 1
systemctl --no-pager --lines=0 status pgbouncer | head -3
pg_isready -h 127.0.0.1 -p 6432 -d "$DB_NAME"

cat <<EOF

PgBouncer is running on 127.0.0.1:6432 in transaction pooling mode.

Switch the app over (in /var/www/project-management-system):
  1. In .env.production, keep the current URL as the direct connection and point
     DATABASE_URL at PgBouncer (same user/password, port 6432):
       DATABASE_DIRECT_URL=<current DATABASE_URL, port 5432>
       DATABASE_URL=<same URL with :5432 changed to :6432>
     Optionally raise WEB_DB_POOL_MAX (e.g. 40): PgBouncer multiplexes them.
  2. pm2 reload ecosystem.config.js --env production

Roll back: restore the old DATABASE_URL and reload PM2.
If you later change the '$DB_USER' password, re-run this script to refresh userlist.txt.
EOF
