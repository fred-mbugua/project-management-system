#!/usr/bin/env bash
# ══════════════════════════════════════════════════════════════════════
# Install the PM & ERP nginx config: real visitor IP behind Cloudflare +
# per-IP rate limits. Backs up the live files, validates with `nginx -t`,
# reloads (no downtime) and rolls back automatically if validation fails.
#
#   sudo bash deploy/nginx/apply-nginx.sh
# ══════════════════════════════════════════════════════════════════════
set -euo pipefail

SITE=projects.freestylecodetechnologies.com.conf
SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
STAMP="$(date +%Y%m%d-%H%M%S)"
BACKUP=/etc/nginx/pmerp-backup-$STAMP

if [[ $EUID -ne 0 ]]; then
  echo "Run with sudo: sudo bash $0" >&2
  exit 1
fi

TARGETS=(
  "/etc/nginx/sites-available/$SITE"
  "/etc/nginx/conf.d/pmerp-ratelimit-zones.conf"
  "/etc/nginx/snippets/pmerp-cloudflare-realip.conf"
)

echo "==> Backing up current files to $BACKUP"
mkdir -p "$BACKUP"
for f in "${TARGETS[@]}"; do
  [[ -f "$f" ]] && cp -p "$f" "$BACKUP/"
done

rollback() {
  echo "!! nginx -t failed; restoring previous configuration" >&2
  for f in "${TARGETS[@]}"; do
    name="$(basename "$f")"
    if [[ -f "$BACKUP/$name" ]]; then cp -p "$BACKUP/$name" "$f"; else rm -f "$f"; fi
  done
  nginx -t
  exit 1
}

echo "==> Installing new configuration"
mkdir -p /etc/nginx/snippets
install -m 644 "$SRC/pmerp-ratelimit-zones.conf" /etc/nginx/conf.d/pmerp-ratelimit-zones.conf
install -m 644 "$SRC/pmerp-cloudflare-realip.conf" /etc/nginx/snippets/pmerp-cloudflare-realip.conf
install -m 644 "$SRC/$SITE" "/etc/nginx/sites-available/$SITE"
ln -sf "/etc/nginx/sites-available/$SITE" "/etc/nginx/sites-enabled/$SITE"

echo "==> Validating"
nginx -t || rollback

echo "==> Reloading nginx (no downtime)"
systemctl reload nginx

cat <<EOF

Done. Backup of the previous files: $BACKUP
Watch for rate-limited requests:   grep ' 429 ' /var/log/nginx/projects-access.log | tail
Roll back manually:                cp $BACKUP/* to their original folders, then: nginx -t && systemctl reload nginx
EOF
